import {
  SESv2Client,
  CreateEmailIdentityCommand,
  GetEmailIdentityCommand,
  DeleteEmailIdentityCommand,
  SendEmailCommand,
  AlreadyExistsException,
} from "@aws-sdk/client-sesv2";
import { logger } from "./logger";

const sesLogger = logger.child({ component: "aws-sesv2" });

let cachedClient: SESv2Client | null = null;

export function hasConfiguredAwsCredentials(): boolean {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim() ?? "";
  return (
    Boolean(accessKeyId) &&
    Boolean(secretAccessKey) &&
    !accessKeyId.startsWith("replace-with-") &&
    !secretAccessKey.startsWith("replace-with-")
  );
}

export function getSesClient(): SESv2Client {
  if (cachedClient) {
    return cachedClient;
  }

  const region = process.env.AWS_REGION?.trim() || "us-east-1";
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();

  if (!accessKeyId || !secretAccessKey) {
    throw new Error("AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be configured");
  }

  cachedClient = new SESv2Client({
    region,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });

  return cachedClient;
}

export function resetSesClientForTesting(client?: SESv2Client | null): void {
  cachedClient = client ?? null;
}

export interface SesDomainIdentityResult {
  domain: string;
  dkimTokens: string[];
  dkimStatus: string;
  verifiedForSending: boolean;
  sesVerified: boolean;
  raw: Record<string, unknown>;
}

export const sesService = {
  /**
   * Registers a domain identity in AWS SES v2 with Easy DKIM (RSA 2048).
   * Idempotently fetches the existing identity if it already exists in SES.
   */
  async createDomainIdentity(domainName: string): Promise<SesDomainIdentityResult> {
    const client = getSesClient();

    try {
      const response = await client.send(
        new CreateEmailIdentityCommand({
          EmailIdentity: domainName,
          DkimSigningAttributes: {
            NextSigningKeyLength: "RSA_2048_BIT",
          },
        }),
      );

      const tokens = response.DkimAttributes?.Tokens ?? [];
      const dkimStatus = response.DkimAttributes?.Status ?? "PENDING";
      const verifiedForSending = Boolean(response.VerifiedForSendingStatus);

      sesLogger.info("ses.identity.created", "Created SES v2 domain identity", {
        domain: domainName,
        dkimStatus,
        tokenCount: tokens.length,
      });

      return {
        domain: domainName,
        dkimTokens: tokens,
        dkimStatus,
        verifiedForSending,
        sesVerified: dkimStatus === "SUCCESS",
        raw: {
          identityType: response.IdentityType,
          verifiedForSendingStatus: response.VerifiedForSendingStatus,
          dkimAttributes: response.DkimAttributes,
        },
      };
    } catch (err) {
      if (err instanceof AlreadyExistsException || (err as { name?: string })?.name === "AlreadyExistsException") {
        sesLogger.warn("ses.identity.already_exists", "SES identity already exists; fetching state", {
          domain: domainName,
        });
        return this.getDomainIdentity(domainName);
      }
      throw err;
    }
  },

  /**
   * Queries AWS SES v2 GetEmailIdentity and checks `DkimAttributes.Status === 'SUCCESS'`.
   */
  async getDomainIdentity(domainName: string): Promise<SesDomainIdentityResult> {
    const client = getSesClient();
    const response = await client.send(
      new GetEmailIdentityCommand({
        EmailIdentity: domainName,
      }),
    );

    const dkimStatus = response.DkimAttributes?.Status ?? "PENDING";
    const tokens = response.DkimAttributes?.Tokens ?? [];
    const verifiedForSending = Boolean(response.VerifiedForSendingStatus);
    const sesVerified = dkimStatus === "SUCCESS";

    sesLogger.debug("ses.identity.checked", "Checked SES domain identity status", {
      domain: domainName,
      dkimStatus,
      verifiedForSending,
      sesVerified,
    });

    return {
      domain: domainName,
      dkimTokens: tokens,
      dkimStatus,
      verifiedForSending,
      sesVerified,
      raw: {
        identityType: response.IdentityType,
        verifiedForSendingStatus: response.VerifiedForSendingStatus,
        verificationStatus: response.VerificationStatus,
        dkimAttributes: response.DkimAttributes,
      },
    };
  },

  async deleteDomainIdentity(domainName: string): Promise<void> {
    const client = getSesClient();
    await client.send(
      new DeleteEmailIdentityCommand({
        EmailIdentity: domainName,
      }),
    );
    sesLogger.info("ses.identity.deleted", "Deleted SES v2 domain identity", {
      domain: domainName,
    });
  },

  async sendRawEmail(input: {
    from: string;
    destinations: string[];
    rawMime: Buffer;
  }): Promise<{ messageId: string }> {
    const client = getSesClient();
    const response = await client.send(
      new SendEmailCommand({
        FromEmailAddress: input.from,
        Destination: {
          ToAddresses: input.destinations,
        },
        Content: {
          Raw: {
            Data: new Uint8Array(input.rawMime),
          },
        },
      }),
    );

    const messageId = response.MessageId ?? "";
    sesLogger.info("ses.email.sent", "Sent raw MIME email via AWS SES v2", {
      from: input.from,
      recipientCount: input.destinations.length,
      messageId,
    });

    return { messageId };
  },
};

import { describe, expect, it } from "vitest";
import { sanitizeEmailHtml } from "@/lib/sanitize";

describe("DOMPurify HTML email sanitizer & tracking blocker", () => {
  it("strips dangerous XSS scripts, event handlers, and iframes", () => {
    const dirty = `
      <div>
        <script>alert('xss')</script>
        <p onclick="stealCookies()">Hello</p>
        <a href="javascript:alert(1)">Click</a>
        <a href="https://example.com">Safe Link</a>
        <iframe src="https://evil.test"></iframe>
        <svg onload="alert(2)"></svg>
      </div>
    `;

    const result = sanitizeEmailHtml(dirty);
    expect(result.html).not.toContain("<script");
    expect(result.html).not.toContain("onclick");
    expect(result.html).not.toContain("javascript:");
    expect(result.html).not.toContain("<iframe");
    expect(result.html).not.toContain("<svg");
    expect(result.html).toContain('href="https://example.com"');
    expect(result.html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("blocks remote tracking images and CSS url() by default", () => {
    const dirty = `
      <p>Welcome!</p>
      <img src="https://tracker.evil.com/open.gif?id=42" width="1" height="1" />
      <div style="background-image: url('https://tracker.evil.com/bg.png')">Box</div>
    `;

    const blocked = sanitizeEmailHtml(dirty, { allowRemoteImages: false });
    expect(blocked.hasBlockedImages).toBe(true);
    expect(blocked.blockedImageCount).toBe(2);
    expect(blocked.html).not.toMatch(/\ssrc="https:\/\/tracker\.evil\.com/);
    expect(blocked.html).toContain('data-blocked-src="https://tracker.evil.com/open.gif?id=42"');
    expect(blocked.html).toContain('style="background-image: none"');
    expect(blocked.html).toContain('data-image-blocked="true"');

    const allowed = sanitizeEmailHtml(dirty, { allowRemoteImages: true });
    expect(allowed.hasBlockedImages).toBe(false);
    expect(allowed.blockedImageCount).toBe(0);
    expect(allowed.html).toContain('src="https://tracker.evil.com/open.gif?id=42"');
  });

  it("rewrites inline cid: images to authenticated attachment URLs", () => {
    const html = '<img src="cid:logo@acme.io" alt="Logo" />';
    const res = sanitizeEmailHtml(html, {
      allowRemoteImages: false,
      cidMap: {
        "logo@acme.io": "/api/mail/messages/12/attachments?mailboxId=abc&index=0&inline=1",
      },
    });

    expect(res.hasBlockedImages).toBe(false);
    expect(res.html).toContain(
      'src="/api/mail/messages/12/attachments?mailboxId=abc&amp;index=0&amp;inline=1"',
    );
  });
});

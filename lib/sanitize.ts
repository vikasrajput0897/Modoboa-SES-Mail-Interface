import createDOMPurify from "dompurify";
import { JSDOM } from "jsdom";

export interface SanitizeEmailHtmlOptions {
  allowRemoteImages?: boolean;
  cidMap?: Record<string, string>;
}

export interface SanitizeEmailHtmlResult {
  html: string;
  blockedImageCount: number;
  hasBlockedImages: boolean;
}

const REMOTE_URL_PATTERN = /^(https?:)?\/\//i;
const SAFE_DATA_IMAGE_PATTERN = /^data:image\/(png|jpe?g|gif|webp);base64,/i;
const CSS_URL_PATTERN = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;

function isRemoteUrl(url: string): boolean {
  const trimmed = url.trim();
  return REMOTE_URL_PATTERN.test(trimmed);
}

function isAllowedImageUrl(url: string, allowRemoteImages: boolean): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (SAFE_DATA_IMAGE_PATTERN.test(trimmed)) return true;
  if (trimmed.startsWith("/api/mail/")) return true;
  if (allowRemoteImages && /^https?:\/\//i.test(trimmed)) return true;
  return false;
}

/**
 * Sanitizes HTML email bodies server-side using DOMPurify + JSDOM.
 * Strips XSS payloads and blocks remote tracking images/pixels by default
 * (storing blocked URLs in `data-blocked-src` so the UI can reveal them on user toggle).
 */
export function sanitizeEmailHtml(
  dirtyHtml: string,
  options: SanitizeEmailHtmlOptions = {},
): SanitizeEmailHtmlResult {
  const allowRemoteImages = options.allowRemoteImages ?? false;
  const cidMap = options.cidMap ?? {};

  const jsdomWindow = new JSDOM("").window;
  const purify = createDOMPurify(jsdomWindow as unknown as Parameters<typeof createDOMPurify>[0]);

  let blockedImageCount = 0;

  purify.addHook("uponSanitizeElement", (node) => {
    if (!node || node.nodeType !== 1) return;
    const el = node as unknown as Element;
    const tag = el.tagName.toLowerCase();

    if (tag === "a") {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer nofollow");
    }

    // Rewrite cid: inline images when present in cidMap
    if (tag === "img") {
      const src = el.getAttribute("src") ?? "";
      if (src.toLowerCase().startsWith("cid:")) {
        const cid = src.slice(4).replace(/^<|>$/g, "").trim();
        if (cidMap[cid]) {
          el.setAttribute("src", cidMap[cid]);
        }
      }
    }
  });

  purify.addHook("afterSanitizeAttributes", (node) => {
    if (!node || node.nodeType !== 1) return;
    const el = node as unknown as Element;
    const tag = el.tagName.toLowerCase();

    if (tag === "img" || tag === "source") {
      const src = el.getAttribute("src");
      const srcset = el.getAttribute("srcset");

      if (src) {
        if (!isAllowedImageUrl(src, allowRemoteImages)) {
          if (isRemoteUrl(src)) {
            blockedImageCount += 1;
            el.setAttribute("data-blocked-src", src);
          }
          el.removeAttribute("src");
          el.setAttribute("data-image-blocked", "true");
          if (!el.getAttribute("alt")) {
            el.setAttribute("alt", "Remote image blocked for privacy");
          }
        }
      }

      if (srcset) {
        if (!allowRemoteImages) {
          blockedImageCount += 1;
          el.setAttribute("data-blocked-srcset", srcset);
          el.removeAttribute("srcset");
          el.setAttribute("data-image-blocked", "true");
        }
      }
    }

    // Block remote url(...) in inline CSS background-image / style attributes
    const style = el.getAttribute("style");
    if (style && CSS_URL_PATTERN.test(style)) {
      CSS_URL_PATTERN.lastIndex = 0;
      if (!allowRemoteImages) {
        let hadRemote = false;
        const cleanedStyle = style.replace(CSS_URL_PATTERN, (full, _quote, urlVal: string) => {
          if (isRemoteUrl(urlVal)) {
            hadRemote = true;
            return "none";
          }
          if (SAFE_DATA_IMAGE_PATTERN.test(urlVal)) {
            return full;
          }
          return "none";
        });
        if (hadRemote) {
          blockedImageCount += 1;
          el.setAttribute("data-blocked-style", style);
        }
        el.setAttribute("style", cleanedStyle);
      }
    }
  });

  const cleanHtml = purify.sanitize(dirtyHtml, {
    ALLOWED_TAGS: [
      "a",
      "abbr",
      "b",
      "blockquote",
      "br",
      "caption",
      "code",
      "col",
      "colgroup",
      "dd",
      "del",
      "details",
      "div",
      "dl",
      "dt",
      "em",
      "figcaption",
      "figure",
      "font",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "i",
      "img",
      "ins",
      "li",
      "mark",
      "ol",
      "p",
      "pre",
      "q",
      "s",
      "small",
      "span",
      "strong",
      "sub",
      "summary",
      "sup",
      "table",
      "tbody",
      "td",
      "tfoot",
      "th",
      "thead",
      "tr",
      "u",
      "ul",
    ],
    ALLOWED_ATTR: [
      "align",
      "alt",
      "bgcolor",
      "border",
      "cellpadding",
      "cellspacing",
      "class",
      "color",
      "colspan",
      "data-blocked-src",
      "data-blocked-srcset",
      "data-blocked-style",
      "data-image-blocked",
      "dir",
      "height",
      "href",
      "lang",
      "rel",
      "rowspan",
      "size",
      "src",
      "srcset",
      "style",
      "target",
      "title",
      "valign",
      "width",
    ],
    FORBID_TAGS: [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "button",
      "textarea",
      "select",
      "meta",
      "base",
      "link",
      "svg",
      "math",
    ],
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: [
      "data-blocked-src",
      "data-blocked-srcset",
      "data-blocked-style",
      "data-image-blocked",
      "target",
    ],
  });

  purify.removeAllHooks();
  jsdomWindow.close();

  return {
    html: cleanHtml,
    blockedImageCount,
    hasBlockedImages: blockedImageCount > 0,
  };
}

import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MessageStructureObject } from "imapflow";
import {
  headersOf,
  htmlToText,
  isBulk,
  mailIdOf,
  partsOf,
  replyHeaders,
  replySubject,
  threadOf,
} from "../../src/main/contacts/mail-normalize";

/** contacts/mail-normalize.ts: what of a fetched mail is read, by its headers and its structure alone. */

function headers(text: string): Map<string, string> {
  return headersOf(Buffer.from(text));
}

describe("a mail's headers", () => {
  it("are read by lower-case name, folded lines joined, the first of a name kept", () => {
    const read = headers("List-Id: Shop news\r\n <news.shop.example>\r\nReferences: <a@x>\r\nreferences: <b@x>\r\n\r\n");
    assert.equal(read.get("list-id"), "Shop news <news.shop.example>");
    assert.equal(read.get("references"), "<a@x>");
  });

  it("tell a mailing list's or an automatic mail by what they carry, never by its words", () => {
    assert.equal(isBulk(headers("List-Unsubscribe: <mailto:x@y>\r\n")), true);
    assert.equal(isBulk(headers("List-Id: <news.shop.example>\r\n")), true);
    assert.equal(isBulk(headers("Precedence: bulk\r\n")), true);
    assert.equal(isBulk(headers("Precedence: List\r\n")), true);
    assert.equal(isBulk(headers("Auto-Submitted: auto-replied\r\n")), true);
    assert.equal(isBulk(headers("Auto-Submitted: no\r\n")), false);
    assert.equal(isBulk(headers("")), false);
  });

  it("name the mails a mail answers, each once", () => {
    assert.deepEqual(threadOf("<b@x>", headers("References: <a@x> <b@x>\r\n")), ["a@x", "b@x"]);
    assert.deepEqual(threadOf(undefined, headers("")), []);
  });

  it("give a mail its Message-ID as its id, else where it lies on the server", () => {
    assert.equal(mailIdOf("<abc@mail.example>", "7", 42), "abc@mail.example");
    assert.equal(mailIdOf(undefined, "7", 42), "7-42");
  });
});

describe("a reply to a mail", () => {
  it("carries its subject after one Re:, whichever language said so already", () => {
    assert.equal(replySubject("Login fails"), "Re: Login fails");
    assert.equal(replySubject("RE: Login fails"), "RE: Login fails");
    assert.equal(replySubject("AW: Login fails"), "AW: Login fails");
    assert.equal(replySubject("Reports"), "Re: Reports");
    assert.equal(replySubject(""), "Re:");
  });

  it("names the mail and those it answers, and nothing for a mail without a Message-ID", () => {
    const at = { uid: 42, uidValidity: "7" };
    assert.deepEqual(replyHeaders({ ...at, id: "c@x", thread: ["a@x", "b@x"] }), {
      inReplyTo: "<c@x>",
      references: ["<a@x>", "<b@x>", "<c@x>"],
    });
    assert.deepEqual(replyHeaders({ ...at, id: "7-42", thread: [] }), {});
  });
});

/** A part of a mail's structure. */
function part(type: string, fields: Partial<MessageStructureObject> = {}): MessageStructureObject {
  return { type, ...fields };
}

describe("a mail's parts", () => {
  it("are read as its plain text, before its HTML, with its attachments", () => {
    const structure = part("multipart/mixed", {
      childNodes: [
        part("multipart/alternative", { childNodes: [part("text/plain", { part: "1.1" }), part("text/html", { part: "1.2" })] }),
        part("application/pdf", { part: "2", disposition: "attachment", dispositionParameters: { filename: "offer.pdf" }, size: 2048 }),
      ],
    });
    assert.deepEqual(partsOf(structure), {
      text: { part: "1.1", html: false },
      attachments: [{ part: "2", fileName: "offer.pdf", mimetype: "application/pdf", size: 2048 }],
    });
  });

  it("are read as HTML where it has no plain text, an image its HTML shows not attached", () => {
    const structure = part("multipart/related", {
      childNodes: [part("text/html", { part: "1" }), part("image/png", { part: "2", id: "<logo>", parameters: { name: "logo.png" } })],
    });
    assert.deepEqual(partsOf(structure), { text: { part: "1", html: true }, attachments: [] });
  });

  it("take a mail without parts as part 1, and a forwarded mail as an attachment", () => {
    assert.deepEqual(partsOf(part("text/plain")), { text: { part: "1", html: false }, attachments: [] });
    const forwarded = part("multipart/mixed", { childNodes: [part("text/plain", { part: "1" }), part("message/rfc822", { part: "2" })] });
    assert.deepEqual(partsOf(forwarded).attachments, [{ part: "2", fileName: "message.eml", mimetype: "message/rfc822" }]);
  });
});

describe("htmlToText", () => {
  it("keeps the text as lines, drops what is not shown, and reads entities", () => {
    const html =
      "<html><head><title>T</title><style>p{color:red}</style></head><body>" +
      "<p>Hello&nbsp;Mira,</p><div>the login fails<br>since Monday &amp; today.</div>" +
      "<ul><li>Chrome</li><li>Firefox</li></ul><script>alert(1)</script><!-- note -->&#x1F600;&#65;</body></html>";
    assert.equal(htmlToText(html), "Hello Mira,\n\nthe login fails\nsince Monday & today.\n\n- Chrome\n- Firefox\n😀A");
  });

  it("loads nothing an image names, leaving no trace of it", () => {
    assert.equal(htmlToText('<p>See <img src="https://tracker.example/p.gif"> here</p>'), "See  here");
  });
});

import { describe, expect, it } from "vitest";
import { withLoginHint } from "../src/api/tools.js";

describe("login_hint for single-sign-on tools", () => {
  it("withLoginHint only adds a hint to HTTPS ?sso=1 addresses, with a plausible email, never over an existing hint", () => {
    const email = "ana.cruz@jarcgroup.example";
    expect(withLoginHint("https://db.example.test/?sso=1", email)).toBe("https://db.example.test/?sso=1&login_hint=ana.cruz%40jarcgroup.example");
    expect(withLoginHint("https://db.example.test/boards/x?sso=1#top", email)).toBe(
      "https://db.example.test/boards/x?sso=1&login_hint=ana.cruz%40jarcgroup.example#top",
    );
    for (const url of ["https://db.example.test/", "https://db.example.test/?sso=0", "https://db.example.test/?sso=true", "http://db.example.test/?sso=1", "not a url"]) {
      expect(withLoginHint(url, email)).toBe(url);
    }
    expect(withLoginHint("https://db.example.test/?sso=1&login_hint=other%40x.example", email)).toBe("https://db.example.test/?sso=1&login_hint=other%40x.example");
    for (const bad of [undefined, "", "no-at-sign", "two words@x.example"]) {
      expect(withLoginHint("https://db.example.test/?sso=1", bad)).toBe("https://db.example.test/?sso=1");
    }
  });
});

const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const path = require("node:path");
const s = fs.readFileSync(path.join(__dirname,"catlog-mobile.user.js"),"utf8");
const snippet = s.match(/  async function fetchJson\(url, headers = \{\}\) \{[\s\S]*?\n  \}/)?.[0];
assert.ok(snippet, "actual fetchJson function found");
(async () => {
  for (const origin of ["https://chatgpt.com","https://chat.openai.com"]) {
    const requests = [];
    const pageFetch = async (url, options) => {
      new URL(url);
      requests.push({url, options});
      return {ok: true, text: async () => '{"ok":true}'};
    };
    const fetchJson = vm.runInNewContext(snippet + "\nfetchJson", {URL,location:{origin},pageFetch,Error,JSON});
    for (const endpoint of ["/api/auth/session","/backend-api/conversation/test","/backend-api/conversations/test?num_turns=8","/backend-api/conversations/test/messages?before=abc&num_turns=8"]) {
      assert.equal((await fetchJson(endpoint,{Accept:"application/json"})).ok,true);
      assert.equal(requests.at(-1).url,origin+endpoint);
      assert.equal(requests.at(-1).options.credentials,"include");
    }
    await assert.rejects(fetchJson("https://example.com/api/auth/session"),/cross-origin/);
    assert.equal(requests.length,4);
  }
  console.log("PASS: 8 absolute-URL paths, 2 wrong-origin rejections");
})().catch(e => {console.error(e);process.exitCode=1;});
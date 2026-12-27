const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const desktopSource = fs.readFileSync(path.join(root, "api-data.js"), "utf8");
const mobileSource = fs.readFileSync(path.join(root, "userscript/catlog-mobile.user.js"), "utf8");
const desktop = vm.runInNewContext(desktopSource + "\nCCRApiData", {document: {title:"Fixture"}});
const boundary = mobileSource.indexOf("  function exportLabels()");
assert.ok(boundary > 0);
const mobile = vm.runInNewContext(mobileSource.slice(0, boundary) + "\nglobalThis.testApi={normalize,conversationMarkdown,branchMarkdown};})();\ntestApi", {document:{title:"Fixture"},fetch:async()=>{throw new Error("offline fixture");}});
const nodes = {};
function add(id, parent, role, body, metadata = {}) {
  nodes[id] = {id,parent,children:[],message:role ? {id,author:{role},content:{content_type:"text",parts:[body]},create_time:1700000000,metadata} : null};
  if(parent) nodes[parent].children.push(id);
}
add("root",null,null,"");
add("u1","root","user","question-one",{model_slug:"user-ignored"});
add("a1","u1","assistant","answer-one",{model_slug:"gpt-5.6-sol"});
add("u2","a1","user","question-two");
add("a2","u2","assistant","answer-two",{model_slug:"original-slug",resolved_model_slug:"gpt-6.3-astra",default_model_slug:"chat-default"});
add("u3","a2","user","question-three");
add("a3","u3","assistant","answer-three",{default_model_slug:"default-only"});
add("u4","a3","user","question-four");
add("a4","u4","assistant","answer-four");
add("branch","u1","assistant","branch-answer",{resolved_model_slug:"branch-model"});
const raw={id:"fixture",title:"Model test",mapping:nodes,current_node:"a4",catchat_api_source:{mode:"full"}};
const before=JSON.stringify(raw);
const labels={user:"User",assistant:"Assistant"};
for (const [name,api] of [["desktop",desktop],["mobile",mobile]]) {
  const data=api.normalize(raw), branch=data.branches.find(b=>b.id==="branch");
  assert.ok(branch,name);
  assert.equal(data.messages[1].model,"gpt-5.6-sol");
  assert.equal(data.messages[3].model,"gpt-6.3-astra");
  assert.equal(data.messages[3].modelSlug,"original-slug");
  assert.equal(data.messages[5].model,null);
  assert.equal(data.messages[7].model,null);
  assert.equal(data.messages[0].model,undefined);
  const exportChat=(ts,models)=>name==="desktop"?api.conversationMarkdown(data,labels,{includeTimestamps:ts,includeModels:models}):api.conversationMarkdown(data,ts,labels,models);
  const exportBranch=(ts,models)=>name==="desktop"?api.branchMarkdown(data,branch,labels,{includeTimestamps:ts,includeModels:models}):api.branchMarkdown(data,branch,ts,labels,models);
  for (const ts of [true,false]) {
    const md=exportChat(ts,true);
    assert.match(md,/> model: gpt-5\.6-sol\n\nanswer-one/);
    assert.match(md,/> model: gpt-6\.3-astra\n> model_slug: original-slug\n> default_model_slug: chat-default\n\nanswer-two/);
    assert.match(md,/> model: unknown\n> default_model_slug: default-only\n\nanswer-three/);
    assert.match(md,/> model: unknown\n\nanswer-four/);
    assert.equal((md.match(/^> model:/gm)||[]).length,4);
    assert.ok(!md.includes("user-ignored"));
    assert.equal(md.includes("> time:"),ts);
    const noModels=exportChat(ts,false);
    assert.ok(!/^> (?:model|model_slug|default_model_slug):/m.test(noModels));
    assert.equal(noModels.includes("> time:"),ts);
    assert.match(noModels,/answer-four/);
    const bm=exportBranch(ts,true);
    assert.match(bm,/> model: branch-model\n\nbranch-answer/);
    assert.ok(!bm.includes("gpt-5.6-sol"));
    assert.ok(!/^> model:/m.test(exportBranch(ts,false)));
  }
  assert.equal(JSON.stringify(raw),before,"raw remains untouched");
  console.log("PASS: "+name+" switches, mixed models, fallback, unknown, recovered branch, timestamps, raw integrity");
}
const ui=fs.readFileSync(path.join(root,"ui-controller.js"),"utf8");
assert.match(ui,/id="ccr-conversation-models" type="checkbox"/);
assert.match(ui,/settingBool\(CMK, true\)/);
assert.equal((ui.match(/includeModels: includeConversationModels\(\)/g)||[]).length,2);
assert.match(mobileSource,/id="catlog-mobile-models" type="checkbox" checked/);
assert.match(mobileSource,/modelCheckbox\.checked = localStorage\.getItem\(MODEL_KEY\) !== "0"/);
assert.equal((mobileSource.match(/exportLabels\(\), modelCheckbox\.checked/g)||[]).length,2);
console.log("PASS: both UI switches wired to chat and branch exports");

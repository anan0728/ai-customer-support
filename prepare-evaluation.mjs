import { writeFileSync, mkdirSync } from "node:fs";
const base = "http://127.0.0.1:8788/api/";
let cookie = "";
async function call(path, body) {
  const res = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  cookie = res.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ") || cookie;
  const data = await res.json();
  if (!res.ok) throw Error(data.error);
  return data;
}
const docs = await call("ops/docs");
const reg = docs.find((d) => d.name === "注册文档");
if (!reg?.live || reg.live !== reg.versions.at(-1).v)
  throw Error("注册文档存在未发布草稿，请先人工核对");
let raw = reg.versions.at(-1).raw;
const old = "3. 平台运营审核，初审通过后；操作人在客户端完成人脸识别并签署合同。";
const updated = "3. 平台运营审核，初审通过后；平台提供人脸识别二维码，操作人使用本人支付宝扫码完成人脸识别，并在过程中按照流程签署合同。";
if (raw.includes(old)) raw = raw.replace(old, updated);
else if (!raw.includes(updated)) throw Error("线上注册流程已变化，请先人工核对");
raw = raw.replace("注册完成，用户首次登录系统，需完成人脸识别", "注册完成，用户首次登录系统，需完成人员识别");
if (raw !== reg.versions.at(-1).raw) {
  await call("ops/doc", { name: reg.name, action: "savePublish", raw, baseVersion: reg.versions.length });
}
const histories = await Promise.all(["注册文档", "产品介绍"].map((name) =>
  call("ops/preview?name=" + encodeURIComponent(name))));
const parts = histories.flatMap((d) => d.versions.find((v) => v.v === d.live).parts);
const cases = [
  ["线上注册需要准备哪些资料？", [["线上注册","填写企业信息"],["线上注册","若非法人"]]],
  ["非法人代办线上注册，需要提供什么？", [["线上注册","填写企业信息"],["线上注册","若非法人"]]],
  ["线下注册需要哪些资料和后续文件？", [["线下注册","填写企业信息"],["线下注册","初审通过后"],["线下注册","终审通过后"],["线下注册","纸质材料邮寄"]]],
  ["线上注册大概需要多长时间？", [["注册说明","线上注册："]]],
  ["线下注册审核一般几天？", [["注册说明","线下注册："]]],
  ["线上注册初审通过后，怎么签约？", [["线上注册","人脸识别二维码"]]],
  ["线下注册时，《个人信息授权书》什么时候签？", [["线下注册","初审通过后"]]],
  ["注册完成后首次登录需要做什么？", [["注册完成操作","首次登录"]]],
  ["电子债权平台融资的资金方是哪家？", [["电子债权凭证","运营方指定金融机构"]]],
  ["电子债权平台融资利率是多少？", [["电子债权凭证","利率3%"]]],
  ["电子债权转出去需要满足什么条件？", [["电子债权凭证","双方必须建立贸易关系"]]],
  ["保理付需要核心企业完成什么操作后才能融资？", [["保理付","核心企业确权后"]]],
  ["保理付的定价是多少？", [["保理付","利率3%"]]],
  ["保理付融资需要签什么协议？", [["保理付","供应商融资时"]]],
  ["订E融可以按订单金额的多少比例融资？", [["订E融","融资最高比例"]]],
  ["订E融融资时要上传什么？", [["订E融","融资时需上传"]]],
  ["订E融的订单额度能循环使用吗？", [["订E融","有效期内"]]],
  ["订E融的利率是多少？", []],
  ["如何下载平台 APP？", []],
  ["如何修改平台登录密码？", []],
];
const dataset = cases.map(([question, selectors], index) => ({
  id: index + 1,
  question,
  gold: selectors.map(([title, fragment]) => {
    const matches = parts.filter((p) => p.title === title && p.text.includes(fragment));
    if (matches.length !== 1) throw Error("无法唯一绑定标注：" + question + " " + fragment);
    const { name, v, id, line, text, title: section } = matches[0];
    return { name, version: v, id, line, section, text };
  }),
  expected: selectors.length ? "知识片段" : "无依据转人工",
  note: index === 4 ? "原文提供线下注册总时长，未单列审核时长；此片段为相关依据，不能断言审核时长。" : index === 12 ? "文档仅列利率范围，具体定价与其他费用未说明。" : "",
}));
mkdirSync("evaluation", { recursive: true });
writeFileSync("evaluation/labeled-cases.json", JSON.stringify({ created: new Date().toISOString(), scope: "20题人工标注，演示基线；第5题为相关但不足以证明审核时长的片段", versions: histories.map(({ name, live }) => ({ name, version: live })), cases: dataset }, null, 2));
console.log("知识版本及标注集已保存", JSON.stringify(histories.map(({ name, live }) => ({ name, live }))));

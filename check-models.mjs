import {
  detectIntent,
  embedTexts,
  embeddingModel,
  intentModel,
} from "./model-providers.mjs";

for (const [name, variable, check] of [
  [
    embeddingModel,
    "SILICONFLOW_API_KEY",
    async () => {
      const [vector] = await embedTexts(["模型连通性测试"]);
      return vector.length + " 维";
    },
  ],
  [
    intentModel,
    "DASHSCOPE_API_KEY",
    async () => {
      return "测试意图 " + (await detectIntent("注册需要准备什么资料？"));
    },
  ],
]) {
  if (!process.env[variable]) {
    console.log(name + " · 未配置 " + variable);
    process.exitCode = 1;
    continue;
  }
  try {
    console.log(name + " · " + (await check()));
  } catch (error) {
    console.error(name + " · " + error.message);
    process.exitCode = 1;
  }
}

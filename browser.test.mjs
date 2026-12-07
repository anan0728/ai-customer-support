import { chromium } from "playwright-core";
import { mkdirSync, readFileSync } from "node:fs";
mkdirSync("acceptance", { recursive: true });
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
const server = spawn(process.execPath, ["server.mjs"], {
  env: {
    ...process.env,
    PORT: "18789",
    DB_FILE: ":memory:",
    OPS_PASSWORD: "",
    AGENT_PASSWORD: "",
    LLM_API_KEY: "",
    SILICONFLOW_API_KEY: "",
    DASHSCOPE_API_KEY: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let browser;
try {
  await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => {
      throw Error("服务未启动");
    }),
  ]);
  browser = await chromium.launch({
    executablePath:
      process.env.BROWSER_PATH ||
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true,
  });
  const session = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await session.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // 双击入口使用默认端口，测试中的所有请求都留在隔离服务内。
  let reachable = false;
  await page.route("http://127.0.0.1:8788/**", (route) => {
    if (route.request().method() === "HEAD")
      return reachable ? route.fulfill({ status: 204 }) : route.abort();
    return route.fulfill({
      status: 302,
      headers: { location: "http://127.0.0.1:18789/" },
    });
  });
  await page.goto(new URL("./index.html#messages", import.meta.url).href);
  await page.getByText("请确认已在项目目录运行 npm start", { exact: false }).waitFor();
  assert.equal(await page.getByRole("link", { name: "打开客服系统" }).getAttribute("href"),
    "http://127.0.0.1:8788/#messages");
  reachable = true;
  await page.reload({ waitUntil: "commit" });
  await page.waitForURL("http://127.0.0.1:18789/#messages");
  await page.locator("#rows").waitFor();
  await page.unroute("http://127.0.0.1:8788/**");
  await page.goto("http://127.0.0.1:18789");
  const click = (t) =>
    page.getByRole("button", { name: t, exact: true }).last().click();
  let count = 0;
  for (let q of ["注册资料", "注册审批时长", "融资资金方", "如何签约"]) {
    await click(q);
    await page.waitForFunction(
      (n) => document.querySelectorAll(".customer").length === n,
      ++count,
    );
  }
  await page
    .getByRole("textbox", { name: "问题", exact: true })
    .fill("保理付走哪家资金方？");
  await click("发送");
  await page
    .getByText("金融机构由运营方指定", { exact: false })
    .first()
    .waitFor();
  assert.equal(await page.locator(".feed .avatar-user").count(), 5);
  assert.ok((await page.locator(".feed .avatar-ai").count()) > 0);
  assert.equal(
    await page.locator(".feed .bubble :is(time,button,.meta)").count(),
    0,
  );
  assert.equal(
    await page
      .locator(".feed .message-meta")
      .filter({
        hasText: /客服助手|客户|注册文档|产品介绍|关键词检索|标准答案/,
      })
      .count(),
    0,
  );
  assert.equal(
    await page.locator(".feed .bubble").count(),
    await page.locator(".feed .message-meta time").count(),
  );
  const feedRect = await page.locator(".feed").boundingBox(),
    controlsRect = await page.locator(".chat-controls").boundingBox();
  assert.ok(feedRect.y + feedRect.height <= controlsRect.y + 1);
  await click("👍");
  await page.getByText("已记录，谢谢反馈").waitFor();
  await page.screenshot({ path: "acceptance/feedback-positive.png" });
  await click("👎");
  await page.getByText("是否转人工？", { exact: true }).waitFor();
  await page.screenshot({ path: "acceptance/feedback-negative.png" });
  await page.reload();
  await page
    .locator(".message-feedback")
    .filter({ hasText: "是否转人工？" })
    .getByRole("button", { name: "转人工", exact: true })
    .click();
  await page.screenshot({ path: "acceptance/client.png", fullPage: true });
  await page.getByText("已转人工核实", { exact: false }).waitFor();
  await page.getByText("运营端入口", { exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.locator("#rows .row").first().click();
  assert.equal(await page.locator("input[type=password]").count(), 0);
  await page.locator("#reply").waitFor();
  await page
    .locator("#detail .meta")
    .filter({ hasText: "产品介绍 · 标准答案" })
    .waitFor();
  let url = page.url();
  await page.reload();
  await click("接单");
  await page
    .getByRole("button", { name: "接单", exact: true })
    .waitFor({ state: "detached" });
  await page.locator("#reply").fill("已收到，正在核实。");
  await click("回复");
  await page.getByText("已收到，正在核实。", { exact: false }).last().waitFor();
  const customerPage = await page.context().newPage();
  await customerPage.goto("http://127.0.0.1:18789");
  await customerPage
    .getByPlaceholder("回复人工客服…")
    .fill("我已经把资料补齐了。");
  await customerPage.getByRole("button", { name: "发送", exact: true }).click();
  await page.bringToFront();
  await page
    .locator(".conversation-history .incoming")
    .filter({ hasText: "我已经把资料补齐了。" })
    .waitFor();
  await click("直接结案");
  await customerPage.bringToFront();
  await customerPage.getByText("本次咨询已结束", { exact: true }).waitFor();
  await customerPage.close();
  let failed = false;
  await page.route("**/api/ops/card?**", async (route) => {
    if (!failed && route.request().url().endsWith("i=0")) {
      failed = true;
      await route.fulfill({ status: 503, body: "{}" });
    } else await route.continue();
  });
  await click("运营数据分析");
  assert.match(await page.locator(".ops-location").textContent(), /客服工作台.*运营数据分析/);
  assert.equal(await page.locator(".ops-shell main h1").count(), 0);
  assert.match(await page.locator(".risk-banner").textContent(), /风险提醒/);
  assert.equal(await page.locator(".risk-banner").evaluate((banner) => getComputedStyle(banner).fontWeight), "700");
  assert.match(await page.locator(".analytics-note").textContent(), /包含进行中的会话/);
  await click("会话数 · 重试");
  await page.locator("#trend canvas").waitFor();
  await page.setViewportSize({ width: 1760, height: 900 });
  await page.waitForFunction(() => {
    const trend = document.querySelector("#trend");
    const width = trend.getBoundingClientRect().width;
    return width > 950 && Math.abs(trend.querySelector("canvas").getBoundingClientRect().width - width) < 2;
  });
  const cards = page.locator(".cards button");
  assert.equal(await cards.count(), 6);
  assert.match(await cards.first().textContent(), /较上期 \+1 次/);
  assert.match(await cards.nth(1).textContent(), /较上期 --/);
  assert.doesNotMatch(await cards.nth(1).textContent(), /低于 80% 提醒/);
  assert.doesNotMatch(await cards.nth(2).textContent(), /高于 10% 提醒/);
  const positions = await cards.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
  assert.ok(positions.slice(0, 3).every((top) => top === positions[0]));
  assert.ok(positions.slice(3).every((top) => top === positions[3] && top > positions[0]));
  const download = page.waitForEvent("download");
  await page.getByLabel("导出趋势").selectOption("png");
  assert.equal((await download).suggestedFilename(), "会话趋势.png");
  await page.screenshot({ path: "acceptance/analytics.png", fullPage: true });
  await page.locator("#days").selectOption("1");
  await page.locator(".cards button").first().click();
  assert.ok((await page.locator("#drill").textContent()).includes("人工已处理"));
  assert.equal(await page.locator("#drill table").count(), 1);
  const csvDownload = page.waitForEvent("download");
  await page.getByLabel("导出趋势").selectOption("csv");
  const trendDownload = await csvDownload;
  assert.equal(trendDownload.suggestedFilename(), "会话趋势.csv");
  const trendCsv = readFileSync(await trendDownload.path(), "utf8");
  assert.match(trendCsv, /日期.*会话量.*AI解决率/);
  assert.equal(trendCsv.trim().split("\n").length, 2);
  await page.evaluate(() => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
    Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
      ...descriptor,
      get() {
        const view = descriptor.get.call(this);
        if (view) view.print = () => {
          window.trendPrint = {
            title: view.document.title,
            charts: view.document.images.length,
            hasDashboard: Boolean(view.document.querySelector(".cards, #drill")),
          };
          view.dispatchEvent(new view.Event("afterprint"));
        };
        return view;
      },
    });
  });
  await page.getByLabel("导出趋势").selectOption("pdf");
  await page.waitForFunction(() => window.trendPrint);
  assert.deepEqual(await page.evaluate(() => window.trendPrint), {
    title: "会话量与 AI 解决率趋势",
    charts: 1,
    hasDashboard: false,
  });
  const detailDownload = page.waitForEvent("download");
  await click("下载明细 CSV");
  const downloadedDetail = await detailDownload;
  assert.equal(downloadedDetail.suggestedFilename(), "会话数明细.csv");
  assert.match(readFileSync(await downloadedDetail.path(), "utf8"), /人工已处理/);
  await page.locator(".cards button").filter({ hasText: "召回率" }).click();
  const recallDetail = page.locator("#drill");
  assert.match(await recallDetail.textContent(), /召回率明细.*第 1 \/ 3 页/s);
  assert.equal(await recallDetail.locator("tbody tr").count(), 8);
  await click("下一页");
  assert.match(await recallDetail.textContent(), /第 2 \/ 3 页/);
  await click("下一页");
  assert.equal(await recallDetail.locator("tbody tr").count(), 4);
  assert.equal(await recallDetail.getByRole("button", { name: "下一页" }).isDisabled(), true);
  const recallDownload = page.waitForEvent("download");
  await click("下载明细 CSV");
  const downloadedRecall = await recallDownload;
  assert.equal(downloadedRecall.suggestedFilename(), "召回率明细.csv");
  const recallCsv = readFileSync(await downloadedRecall.path(), "utf8");
  assert.equal(recallCsv.trim().split("\n").length, 21);
  assert.match(recallCsv, /线上注册需要准备哪些资料/);
  assert.match(recallCsv, /如何修改平台登录密码/);
  await click("知识库配置");
  await page.getByRole("button", { name: /产品介绍 ·/ }).click();
  assert.equal(await page.locator("#raw").getAttribute("readonly"), "");
  assert.equal(await page.getByRole("button", { name: "保存草稿", exact: true }).count(), 0);
  await click("编辑");
  assert.equal(await page.locator("#raw").getAttribute("readonly"), null);
  await page.getByRole("button", { name: "保存并发布", exact: true }).waitFor();
  await click("取消编辑");
  await click("新增文档");
  await page.locator("#name").fill("操作验收文档");
  await page.locator("#raw").fill("# FAQ：测试问题\n测试答案");
  await click("保存并发布");
  const updatedDoc = page.getByRole("button", { name: /操作验收文档 · 在线 v1/ });
  await updatedDoc.waitFor();
  assert.match(await updatedDoc.textContent(), /更新时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  page.once("dialog", (dialog) => dialog.dismiss());
  await click("作废");
  await page.getByRole("button", { name: /操作验收文档 · 在线 v1/ }).waitFor();
  await page.getByRole("button", { name: /产品介绍 ·/ }).click();
  await click("切词与版本");
  await page.waitForFunction(() =>
    document.querySelector("#preview")?.textContent.includes("terms"),
  );
  await page.goto(url);
  await page
    .locator("#detail")
    .getByText("已收到，正在核实。", { exact: false })
    .waitFor();
  await click("预览客户端");
  await page
    .locator(".feed")
    .getByText("已收到，正在核实。", { exact: false })
    .waitFor();
  await page.locator(".feed .avatar-agent .headset").waitFor();
  await page.getByText("本次咨询已结束", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await click("发起新咨询");
  await page.getByText("您好，有什么可以帮您？", { exact: true }).waitFor();
  await click("融资资金方");
  await page.getByRole("button", { name: "已解决，结束本次咨询" }).waitFor();
  await page.screenshot({ path: "acceptance/consultation-active.png" });
  const activeId = await page.evaluate(() => localStorage.chat);
  await click("已解决，结束本次咨询");
  await page.getByText("本次咨询已结束", { exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "发起新咨询" }).waitFor();
  assert.equal(await page.locator(".compose").isVisible(), false);
  assert.equal(await page.locator(".feed .customer").count(), 1);
  await page.screenshot({ path: "acceptance/consultation-ended.png" });
  await click("发起新咨询");
  await page.getByText("您好，有什么可以帮您？", { exact: true }).waitFor();
  assert.notEqual(await page.evaluate(() => localStorage.chat), activeId);
  assert.equal(await page.locator(".compose input").isEnabled(), true);
  await click("如何签约");
  await page
    .getByText("您想了解注册时怎么签署文件，还是办理融资时要签哪份协议？", {
      exact: true,
    })
    .waitFor();
  await page.locator(".compose input").fill("线上注册");
  await click("发送");
  await page
    .locator(".feed .bubble")
    .filter({
      hasText: "初审通过后，请由操作人在客户端完成人脸识别并签署合同。",
    })
    .waitFor();
  assert.doesNotMatch(
    await page.locator(".feed .bubble").last().innerText(),
    /填写企业信息|营业执照/,
  );
  assert.ok((await page.locator(".feed .avatar-ai .robot-face").count()) > 0);
  assert.ok(
    (await page.locator(".feed .avatar-user .avatar-person").count()) > 0,
  );
  await page.screenshot({ path: "acceptance/registration-signing.png" });
  for (const channel of ["线上", "线下"]) {
    await click("已解决，结束本次咨询");
    await click("发起新咨询");
    await page.getByText("您好，有什么可以帮您？", { exact: true }).waitFor();
    await click("注册资料");
    await page.getByText("您办线上还是线下注册？", { exact: true }).waitFor();
    await page.locator(".compose input").fill(channel);
    await click("发送");
    const answer = page
      .locator(".feed .bubble")
      .filter({ hasText: "首批需上传营业执照" });
    await answer.waitFor();
    const text = await answer.innerText();
    assert.match(
      text,
      channel === "线上"
        ? /非法人代办时.*授权书/
        : /初审通过后.*《个人信息授权书》/,
    );
    assert.doesNotMatch(text, /填写企业信息|人脸识别|注册成功/);
    await page.screenshot({
      path:
        "acceptance/materials-" +
        (channel === "线上" ? "online" : "offline") +
        ".png",
    });
  }
  // 分页与工单通知使用独立访客和实际接口生成，仅写入本次测试的内存数据库。
  for (let i = 0; i < 8; i++) {
    const visitor = await browser.newContext();
    try {
      const base = "http://127.0.0.1:18789/api/";
      const post = async (path, data) => {
        const response = await visitor.request.post(base + path, { data });
        assert.equal(response.status(), 200);
        return response.json();
      };
      const { id } = await post("new", {});
      await post("send", {
        id,
        text:
          i % 3 === 0
            ? "转人工"
            : i % 3 === 1
              ? "保理付融资资金方"
              : "线上注册审批时长",
        event: "list-test",
      });
      if (i % 3 === 1) await post("resolve", { id });
    } finally {
      await visitor.close();
    }
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByText("运营端入口", { exact: true }).click();
  await page
    .locator(".pager")
    .getByText("第 1 / 2 页", { exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "上一页", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(await page.locator("#rows .row").count(), 8);
  const firstUrl = page.url();
  await click("下一页");
  await page
    .locator(".pager")
    .getByText("第 2 / 2 页", { exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "下一页", exact: true })
      .isDisabled(),
    true,
  );
  assert.notEqual(page.url(), firstUrl);
  await page.reload();
  await page
    .locator(".pager")
    .getByText("第 2 / 2 页", { exact: true })
    .waitFor();
  await click("上一页");
  const filters = page.locator(".conversation-list .inbox-filters");
  for (const [label, style] of [
    ["待人工处理", "waiting"],
    ["AI已处理", "auto"],
    ["人工已处理", "handled"],
  ]) {
    await filters
      .getByRole("button", { name: new RegExp("^" + label) })
      .click();
    const rows = page.locator("#rows .conversation-row");
    assert.ok((await rows.count()) > 0);
    assert.equal(await rows.count(), await rows.locator("." + style).count());
    assert.equal(await page.locator("#rows .intent-trace").count(), 0);
  }
  await click("用户");
  await page
    .locator(".profile-fields")
    .getByText("本地演示", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await click("站内信");
  await page.locator(".notice-link").first().click();
  await page
    .locator(".conversation-history .incoming .avatar-user")
    .first()
    .waitFor();
  const trace = page.locator(".intent-trace").first();
  assert.equal(await trace.getAttribute("open"), null);
  await trace.locator(":scope > summary").click();
  assert.notEqual(await trace.getAttribute("open"), null);
  assert.match(await trace.textContent(), /意图 ID（[A-Z]+）/);
  assert.match(await trace.textContent(), /意图识别方式/);
  assert.match(await trace.textContent(), /意图识别依据/);
  assert.match(await trace.textContent(), /处理动作/);
  assert.match(await trace.textContent(), /处理依据/);
  await click("消息");
  await page
    .locator(".inbox-filters button[aria-pressed=true]")
    .filter({ hasText: "全部" })
    .waitFor();
  await page.screenshot({
    path: "acceptance/operations-messages.png",
    fullPage: true,
  });
  await click("退出系统");
  await page.locator(".phone").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "PASS 两端对话、逐条赞踩及刷新恢复、原消息转人工、人工回复后客户追问、运营直接结案、状态筛选、分页及深链、头像与识别依据、站内信、用户面板及退出",
  );
} finally {
  await browser?.close();
  server.kill();
}

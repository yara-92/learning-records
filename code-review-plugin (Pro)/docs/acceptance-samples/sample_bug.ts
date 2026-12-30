// 验收样例：故意包含多种问题，用于测试 code-review 插件的 TypeScript 规则。请勿用于生产。
import express from "express";
import { exec } from "child_process";
import _ from "lodash";

const app = express();
app.use(express.json());

const DB_PASSWORD = "P@ssw0rd-EXAMPLE";            // 问题：硬编码密钥

interface User { id: number; name: string; role: "admin" | "user" }

app.get("/user/:id", async (req, res) => {
  const resp = await fetch(`http://internal/api/users/${req.params.id}`); // 问题：未检查 resp.ok、无超时
  const user = (await resp.json()) as User;       // 问题：类型断言代替运行时校验
  res.send(`<h1>Hello ${req.query.name}</h1>`);   // 问题：XSS（未转义）
});

app.post("/settings", (req, res) => {
  const cfg = _.merge({}, req.body);              // 问题：可能的原型污染（取决于 lodash 版本）
  [1, 2, 3].forEach(async (n) => {                // 问题：forEach + async，不会等待
    await save(n);
  });
  save(cfg);                                      // 问题：浮动 Promise，失败被忽略
  res.json({ ok: true });
});

app.get("/ping", (req, res) => {
  exec("ping -c 1 " + req.query.host, (err, out) => res.send(out)); // 问题：命令注入
});

async function save(x: unknown): Promise<void> { /* ... */ }
app.listen(3000);

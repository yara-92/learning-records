# TypeScript / JavaScript 专项审查清单

> 以项目实际的 TS 版本、`tsconfig.json`、运行环境（浏览器 / Node / Deno / Bun）与框架版本为准。
> 通用问题仍按 `checklist-*.md` 检查，这里只列 TS/JS 特有的坑。

## 1. 类型安全
- `strict` 是否开启；新增的 `any`、`as X`（类型断言）、`!`（非空断言）、`// @ts-ignore`、`@ts-expect-error` 是否有必要并有注释
- **类型断言掩盖真实风险**：`JSON.parse(...) as Foo`、`response.json() as Foo` 并没有做运行时校验；外部数据应用 zod / valibot / io-ts 等校验
- `catch (e)` 中的 `e` 应当作 `unknown`，先收窄再使用
- 联合类型是否穷尽处理（`switch` 的 `default` 配合 `never` 检查）
- `null` 与 `undefined` 的语义是否混用；可选链 `?.` 后是否仍假设有值
- 函数返回类型是否显式（公共 API）；`Promise<void>` 与忘记 `return`
- 枚举：`enum` 与字面量联合的取舍；`const enum` 在 `isolatedModules` 下的问题
- 泛型是否过度复杂、可读性差
- 导出的类型变化是否破坏下游使用方（公共库）

## 2. JavaScript 语言陷阱
- `==` / `!=`（应使用 `===`）；真值判断把 `0`、`''` 误当作"无值"（`||` 与 `??` 的区别）
- `parseInt` 缺少进制、`Number('')` 为 0；浮点精度（金额用整数最小单位或 decimal 库）
- `Array.prototype.sort()` 默认按字符串排序；`sort` 会原地修改
- `for...in` 遍历数组/原型属性；`Object.keys` 顺序假设
- `forEach` 中使用 `async/await`（不会等待）；应使用 `for...of` 或 `Promise.all`
- 对象/数组的**可变引用**被共享；浅拷贝与深拷贝；`structuredClone` 的限制
- `this` 绑定丢失（回调中传方法）
- `Date`：月份从 0 开始、时区、解析非标准字符串
- 闭包与 `var`；循环中异步回调使用循环变量
- 正则：全局标志 `g` 的 `lastIndex` 状态、ReDoS

## 3. 异步与错误处理
- **浮动 Promise**（未 `await`、未 `.catch`）：失败静默或触发 `unhandledRejection`
- 串行 `await` 可并行（`Promise.all`）；而并行时一个失败要不要影响其他（`Promise.allSettled`）
- `try/catch` 是否包住了需要捕获的 `await`；错误是否被吞或只 `console.log`
- 自定义错误类：保留 `cause`；不要抛字符串
- 超时与取消：`AbortController` / `fetch` 的 `signal`；`fetch` 对 HTTP 4xx/5xx **不会 reject**，需检查 `response.ok`
- 竞态：快速连续请求时，旧响应覆盖新响应（需取消或序号校验）
- 事件监听/定时器/订阅是否在卸载时清理

## 4. Node.js 后端
- 在请求路径使用同步 API（`fs.readFileSync`、`execSync`、同步加密）阻塞事件循环
- `process.env.X` 可能为 `undefined`；启动时是否集中校验配置
- **原型污染**：对用户提供的对象做深度合并/`Object.assign`/`lodash.merge`（过滤 `__proto__`、`constructor`、`prototype`）
- `child_process.exec` 拼接用户输入（应使用 `execFile`/`spawn` 传参数数组）
- 路径穿越：`path.join(base, userInput)` 后需校验仍在 base 之内
- `eval`、`new Function`、`vm`；不安全的反序列化
- **Express/Koa/Fastify**：异步路由中抛出的错误是否进入统一错误中间件（Express 4 需手动处理）；是否有 `helmet`、合理的 CORS、请求体大小限制、限流；输入校验；鉴权中间件顺序；错误响应不泄露堆栈
- 日志中是否包含令牌、密码、个人信息
- ESM / CJS 混用；顶层 `await`；`__dirname` 在 ESM 中不可用
- 依赖：`postinstall` 脚本、新依赖的来源与体积、锁文件是否同步变更、`npm audit`

## 5. 前端 / React（及类似框架）
- **Hooks 依赖数组**缺失或错误导致过期闭包；`useEffect` 内的订阅/定时器/请求是否清理
- 直接修改 state（`push`、`obj.x = ...`）而不产生新引用
- 列表 `key` 使用数组下标（可重排的列表会出错）
- 在渲染期间产生副作用或随机/时间值（SSR 水合不一致）
- 把可由 props/state 推导的值又存为 state（派生状态不同步）
- `dangerouslySetInnerHTML` / `innerHTML` / `v-html`：是否对不可信内容做净化
- `target="_blank"` 缺少 `rel="noopener noreferrer"`
- 把令牌存入 `localStorage`（易被 XSS 窃取）；敏感信息通过 URL 查询参数传递
- 性能：不必要的重渲染、大列表未虚拟化、未拆分的大依赖、图片未优化
- 可访问性：语义标签、`alt`、键盘可达、表单 `label`
- **Next.js / SSR**：服务端与客户端边界；`NEXT_PUBLIC_*` 前缀变量会暴露给浏览器，不能放密钥；服务端组件/路由处理器中的鉴权

## 6. 构建与模块
- 循环依赖、副作用导入（import 时执行逻辑）
- 动态 `import()` 与 tree-shaking 破坏；整体引入大库（如整个 lodash）
- 环境变量在构建期与运行期的差异
- 产物是否包含 sourcemap/内部信息（面向公网时）

## 7. 测试
- **异步断言遗漏 `await`**，导致用例误通过
- 假定时器（`jest.useFakeTimers`）使用后是否恢复；与 Promise 混用的坑
- Mock 污染：`jest.mock` 提升行为、用例间未重置（`restoreAllMocks`）
- React Testing Library：优先按角色/文本查询而非实现细节；`act` 警告不要忽略
- 快照测试过大、无意义；更新快照前是否确认变更合理
- 网络请求是否被 mock（如 MSW），避免依赖真实服务
- 覆盖失败路径：请求失败、空数据、慢响应

## 8. 建议本地运行的检查（仅提示，勿声称已通过）
`tsc --noEmit`　`eslint .`　`prettier --check .`　`npm test`（或 `vitest run` / `jest`）　`npm audit`（或 `pnpm audit`）

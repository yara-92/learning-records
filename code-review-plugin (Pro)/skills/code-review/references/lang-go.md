# Go 专项审查清单

> 先查看 `go.mod` 中的 `go` 版本：部分行为随版本变化（例如循环变量语义在 Go 1.22 起变为每次迭代独立）。
> 通用问题仍按 `checklist-*.md` 检查，这里只列 Go 特有的坑。

## 1. 错误处理
- **被忽略的 error**：`_ = f()`、完全没接收返回值；`defer f.Close()` 对写入场景应检查 Close 的错误
- 错误是否带上下文：`fmt.Errorf("读取配置 %s: %w", path, err)`；使用 `%w` 才能让 `errors.Is/As` 生效
- 判断错误应使用 `errors.Is` / `errors.As`，而不是比较字符串或 `==`（哨兵错误除外且需未被包装）
- 同一个错误既**记录日志又返回**（重复打印）；应在边界处统一记录
- `panic` 用于业务错误（应返回 error）；库代码中随意 `panic` / `os.Exit` / `log.Fatal`
- `recover` 是否仅在必要处使用，并记录堆栈
- 返回 `(nil, nil)` 这种让调用方难以判断的组合

## 2. nil 与类型陷阱
- **nil map 写入会 panic**（读取安全）；未初始化的 map 字段
- **接口持有 typed nil**：返回 `*MyErr(nil)` 作为 `error` 时 `err != nil` 为 true；应直接返回 `nil`
- 对 nil 指针/切片/接口的方法调用、解引用
- **切片别名与 `append`**：子切片共享底层数组，`append` 可能覆盖原数据；需要独立副本时用 `slices.Clone` / `copy`
- 切片越界；`for i := 0; i <= len(s)` 的 off-by-one
- 循环变量捕获（Go < 1.22）：在 goroutine/闭包中使用循环变量；确认 `go.mod` 版本
- `range` 值拷贝：修改的是副本（对大结构体还有拷贝开销）
- 整数溢出与窄化转换（`int64`→`int32`、`uint` 减法下溢）；`len()` 返回 `int`
- 字符串与字节/rune：按字节切分 UTF-8 导致乱码；`len(s)` 不是字符数
- 结构体比较、`==` 用于含切片/map 的类型（编译错误）或用作 map 键

## 3. 并发（重点）
- **Goroutine 泄漏**：无退出条件、阻塞在无人接收/发送的 channel、未处理 `ctx.Done()`
- `context`：作为**第一个参数**传递；不要存入结构体长期持有；`WithCancel/WithTimeout` 的 `cancel` 必须调用（通常 `defer cancel()`）
- 外部调用（HTTP、DB、RPC）是否使用带超时的 context
- **数据竞争**：多个 goroutine 读写共享变量/map 未同步；建议运行 `go test -race`
- `map` 并发读写会直接崩溃（fatal error）；使用 `sync.Mutex`/`sync.RWMutex`/`sync.Map` 或改为 channel 汇聚
- `sync.WaitGroup.Add` 必须在 `go` 之前调用；`Wait` 之后不要复用错误
- **复制含锁的结构体**（`sync.Mutex`、`WaitGroup` 被值拷贝）；`go vet` 能发现
- channel：只由发送方关闭；对已关闭 channel 发送会 panic；关闭 nil channel 会 panic；无缓冲与有缓冲的死锁风险
- `select` 带 `default` 的忙等待；`time.After` 在循环里反复创建（旧版本中定时器直到触发才回收，应使用 `time.NewTimer` + `Stop/Reset`，以实际 Go 版本为准）
- `errgroup`：是否使用 `errgroup.WithContext` 并限制并发（`SetLimit`）
- 锁的粒度与持有时间；锁内调用外部/阻塞操作；加锁顺序不一致导致死锁
- goroutine 中的 `panic` 不会被外层 `recover` 捕获

## 4. 资源管理
- **`defer` 在循环内**：直到函数返回才执行，导致句柄/连接累积；应抽成函数或显式关闭
- `http.Response.Body` 必须关闭；并且需要读完（或丢弃）才能复用连接
- `http.Client` **默认无超时**：应设置 `Timeout` 或使用带 context 的请求；不要每次请求新建 `Client`/`Transport`
- `http.Server` 设置 `ReadHeaderTimeout` / `ReadTimeout` / `WriteTimeout` / `IdleTimeout`（防慢速攻击）
- `database/sql`：`rows.Close()`、检查 `rows.Err()`；事务使用 `defer tx.Rollback()`（Commit 后调用无副作用）；`QueryContext` 等 context 版本；连接池参数（`SetMaxOpenConns` 等）
- `os.File`、`bufio.Writer`（忘记 `Flush`）、临时文件与目录清理
- 优雅退出：监听信号、`server.Shutdown(ctx)`、等待后台 goroutine 结束

## 5. 安全
- SQL 拼接字符串（应使用占位符 `?`/`$1`）
- `exec.Command("sh", "-c", 用户输入)`；应传参数列表且校验输入
- 路径穿越：`filepath.Join` 后用 `filepath.Clean` 与前缀校验；`http.FileServer` 暴露目录；`archive/zip` 的 Zip Slip
- 模板：`text/template` 输出到 HTML（应使用 `html/template`）
- 令牌/密码使用 `math/rand`（应使用 `crypto/rand`）；密码哈希使用 bcrypt/argon2
- TLS：`InsecureSkipVerify: true`；`MinVersion` 过低
- 比较密钥/签名使用 `subtle.ConstantTimeCompare`
- SSRF：服务端请求用户提供的 URL（限制协议、拒绝内网地址、校验重定向）
- 使用 `unsafe`、`reflect` 的必要性与边界检查
- 日志中的敏感信息；`pprof`/`expvar` 调试端口是否暴露公网
- 依赖：`go.sum` 是否同步；运行 `govulncheck`

## 6. 设计与可维护性
- 接口：**在使用方定义小接口**，返回具体类型；避免过早抽象的"大接口"
- 命名：包名短小小写、不与标准库冲突、避免 `util`/`common`；导出标识符有文档注释（以名称开头）
- 避免包级可变全局变量与 `init()` 中的副作用（建连接、读环境变量）
- 构造函数与零值可用性；选项模式（functional options）是否合理使用
- 参数过多、布尔参数含义不清
- 值接收者与指针接收者混用（同一类型应统一）；大结构体按值传递
- 包循环依赖与层次；`internal/` 的使用
- 泛型是否必要，是否降低可读性
- 注释解释"为什么"；`TODO` 是否有负责人/issue

## 7. 性能
- 热路径中的重复分配：循环里 `fmt.Sprintf`、字符串 `+` 拼接（应 `strings.Builder`）、切片/map 未预分配容量（`make([]T, 0, n)`）
- 不必要的 `[]byte` ↔ `string` 转换与拷贝
- 反射、`interface{}` 装箱在热点路径
- `sync.Pool` 的正确使用（不要存放需要保持状态的对象）
- 大 JSON 一次性 `Unmarshal`（可考虑流式 `Decoder`）
- 数据库：循环内逐条查询（N+1）、缺少批量操作与索引
- 优化应有基准支撑：`go test -bench`、`pprof`；没有证据的微优化标为 MINOR/NIT

## 8. 测试
- 使用**表驱动测试**并为每个用例命名（`t.Run`）
- 并行测试 `t.Parallel()` 在 Go < 1.22 下需注意循环变量捕获
- 辅助函数调用 `t.Helper()`；使用 `t.Cleanup` 清理；`t.TempDir()` 代替手写临时目录
- 断言失败信息包含期望值与实际值；比较复杂结构使用 `cmp.Diff`
- 测试中的 goroutine 是否会泄漏、是否有超时；避免 `time.Sleep` 做同步
- 依赖时间/随机/网络/文件系统是否可注入（接口或函数变量）
- 是否在 CI 中运行 `-race`；覆盖错误路径与边界
- 集成测试使用构建标签或 `testing.Short()` 隔离

## 9. 建议本地运行的检查（仅提示，勿声称已通过）
`gofmt -l .`　`go vet ./...`　`go test -race ./...`　`staticcheck ./...` 或 `golangci-lint run`　`govulncheck ./...`

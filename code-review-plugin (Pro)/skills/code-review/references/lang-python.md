# Python 专项审查清单

> 以项目实际使用的 Python 版本与框架版本为准（先看 `pyproject.toml` / `requirements*.txt` / CI 配置）。
> 通用问题仍按 `checklist-*.md` 检查，这里只列 Python 特有的坑。

## 1. 语言陷阱（高频）
- **可变默认参数**：`def f(x, items=[])`、`dataclass` 中 `field = []`（应使用 `None` 或 `field(default_factory=list)`）
- **裸 `except:` / `except Exception: pass`**：吞掉异常、连 `KeyboardInterrupt`/`SystemExit` 一并吞；应捕获具体异常并记录或重新抛出
- **异常链**：重新抛出时使用 `raise NewError(...) from e`，否则丢失根因
- **闭包晚绑定**：循环中创建 lambda/回调引用循环变量
- **`is` 与 `==`**：用 `is` 比较字符串/数字；`is None` 才是正确用法
- **遍历时修改集合**：对 `list`/`dict` 边遍历边增删
- **迭代器/生成器只能消费一次**：被两次使用导致第二次为空
- **`assert` 用于校验输入或权限**：`python -O` 下会被移除，不能当运行时检查
- **浮点与金额**：金额使用 `Decimal` 或整数分，避免 `float`
- **时间**：`datetime.now()`/`utcnow()` 产生无时区对象；跨时区应使用带时区的 `datetime`；比较/相减前确认同为 aware 或 naive
- **文本编码**：`open()` 未指定 `encoding`；二进制/文本模式混用
- **整数除法与取整**：`/` 与 `//`、负数取整行为

## 2. 资源与错误处理
- 文件、连接、锁、临时目录是否使用 `with`（上下文管理器）
- `requests`/`httpx` 调用**是否设置 timeout**（`requests` 默认无超时）
- 重试是否有上限与退避；是否对非幂等操作重试
- 日志：使用延迟格式化 `logger.info("x=%s", x)`；`logger.exception` 在 except 中记录堆栈；不要记录敏感数据

## 3. 安全（Python 特有）
- `eval` / `exec` / `compile` 作用于外部输入
- `pickle` / `marshal` / `yaml.load`（应使用 `yaml.safe_load`）处理不可信数据
- `subprocess` 使用 `shell=True` 拼接字符串（应传参数列表）；`os.system`
- SQL 使用 f-string / `%` / `+` 拼接（应使用参数化）
- 路径拼接用户输入：使用 `pathlib` 并校验解析后路径仍在允许目录内（防 `../`）
- `tempfile.mktemp`（应使用 `NamedTemporaryFile` / `mkdtemp`）
- 随机数用于令牌/密码时应使用 `secrets`，不是 `random`
- `hashlib.md5/sha1` 用于安全场景；密码哈希应使用 bcrypt/argon2/scrypt
- `ssl` 校验被关闭：`verify=False`、`_create_unverified_context`
- Jinja2 模板：`autoescape` 是否开启；`|safe` 的使用；`render_template_string` 拼接用户输入
- 依赖：`pip install` 的来源、是否固定版本/哈希

## 4. 并发与异步
- **`async def` 中调用阻塞函数**（`time.sleep`、同步 `requests`、重 CPU 计算）会卡住事件循环；应使用异步库或 `asyncio.to_thread` / 进程池
- **忘记 `await`**：产生未执行的协程（会有 `RuntimeWarning`）
- **`asyncio.create_task` 的引用未保存**：任务可能被回收；异常未被观察
- 取消处理：捕获 `CancelledError` 后是否继续抛出；`finally` 中清理
- 线程共享可变状态未加锁；GIL 不保证复合操作原子
- `multiprocessing` 与 fork、全局状态、不可 pickle 对象
- 超时：`asyncio.wait_for`/`asyncio.timeout` 是否包住外部调用

## 5. 类型与结构
- 公共函数是否有类型注解；`Any` 滥用；`Optional` 是否真被处理
- 运行 `mypy`/`pyright`（若项目已启用）并关注新增的 `# type: ignore`
- 循环导入、导入时副作用（模块顶层读取配置、建连接）
- 全局可变状态与单例；模块级缓存无上限（`lru_cache(maxsize=None)` 的内存增长）
- `__eq__` 与 `__hash__` 一致性；可变对象作为字典键
- `dataclass(frozen=True)` / `slots` 的使用是否合适

## 6. 性能
- 循环内字符串 `+=` 拼接大量数据（应 `''.join`）
- 在 `list` 里做 `in` 查找（应使用 `set`/`dict`）
- 一次性 `.read()`/`list()` 大数据（应流式/生成器）
- pandas：逐行 `iterrows`/`apply` 可向量化；链式赋值（`SettingWithCopy`）；不必要的拷贝
- ORM 的 N+1：Django 使用 `select_related` / `prefetch_related`；SQLAlchemy 使用 `joinedload` / `selectinload`
- 正则灾难性回溯（嵌套量词）

## 7. 框架要点
**Django**：`DEBUG=True`、`ALLOWED_HOSTS`、`SECRET_KEY` 入库；`@csrf_exempt`；`raw()`/`extra()`/`cursor.execute` 拼接；`mark_safe`；迁移是否可回滚、是否锁大表；`get()` 未处理 `DoesNotExist`/`MultipleObjectsReturned`；视图权限校验与对象级权限；`bulk_create` 不触发信号
**Flask**：`app.run(debug=True)` 上生产；`SECRET_KEY`；`request.args/json` 未校验；`send_file` 路径
**FastAPI**：Pydantic 模型校验是否充分；鉴权是否通过依赖注入统一施加；`def` 与 `async def` 选择；后台任务异常；`response_model` 避免泄露内部字段
**SQLAlchemy**：Session 生命周期与回滚；懒加载触发 N+1；事务边界；`text()` 拼接

## 8. 测试
- `unittest.mock.patch` 的**目标路径**应是"使用处"而非"定义处"
- `pytest` fixture 作用域是否导致状态泄漏；是否依赖用例执行顺序
- 时间/随机/网络是否被固定（`freezegun`、`monkeypatch`、`responses`）
- 异步测试是否使用 `pytest-asyncio`/`anyio` 且真正 `await`
- 断言不要只写 `assert result`；异常用 `pytest.raises(..., match=...)`
- 参数化覆盖边界值（空、`None`、极大、Unicode）

## 9. 建议本地运行的检查（仅提示，勿声称已通过）
`ruff check .`　`ruff format --check .`　`mypy .`（或 `pyright`）　`pytest -q`　`bandit -r src`（若项目使用）　`pip-audit`（依赖漏洞）

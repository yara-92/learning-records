// 验收样例：故意包含多种问题，用于测试 code-review 插件的 Go 规则。请勿用于生产。
package main

import (
	"database/sql"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"os"
)

var cache = map[string]string{} // 问题：并发读写 map 无同步

func handler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("name")
		rows, _ := db.Query("SELECT id FROM users WHERE name = '" + name + "'") // 问题：SQL 注入；忽略 error；rows 未关闭
		_ = rows

		go func() { // 问题：goroutine 无退出条件/未传 context
			for {
				cache[name] = fmt.Sprint(rand.Int()) // 问题：数据竞争；math/rand 生成令牌
			}
		}()

		resp, err := http.Get("http://example.com/" + name) // 问题：默认 client 无超时；SSRF 风险
		if err != nil {
			return
		}
		b, _ := io.ReadAll(resp.Body) // 问题：Body 未关闭；忽略 error
		w.Write(b)
	}
}

func readAll(paths []string) {
	for _, p := range paths {
		f, _ := os.Open(p)
		defer f.Close() // 问题：循环内 defer，句柄累积；忽略 error
	}
}

func get() error {
	var e *MyErr
	return e // 问题：typed nil，返回的 error != nil
}

type MyErr struct{}

func (*MyErr) Error() string { return "x" }

func main() { http.ListenAndServe(":8080", nil) } // 问题：未设置服务器超时；忽略返回 error

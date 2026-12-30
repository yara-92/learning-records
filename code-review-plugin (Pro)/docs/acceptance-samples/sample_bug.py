"""验收样例：故意包含多种问题，用于测试 code-review 插件。
请勿用于生产。其中密钥为虚构占位值。"""
import sqlite3

API_KEY = "sk-live-EXAMPLE1234567890abcdef"   # 问题：硬编码密钥


def get_user(db_path, username):
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    # 问题：SQL 字符串拼接 -> 注入
    cur.execute("SELECT * FROM users WHERE name = '" + username + "'")
    row = cur.fetchone()
    return row                                  # 问题：连接未关闭


def add_tags(item, tags=[]):                    # 问题：可变默认参数
    tags.append(item)
    return tags


def read_config(path):
    try:
        f = open(path)                          # 问题：文件未关闭
        return f.read()
    except:                                     # 问题：裸 except 且吞掉异常
        pass


def average(nums):
    return sum(nums) / len(nums)                # 问题：空列表 -> ZeroDivisionError

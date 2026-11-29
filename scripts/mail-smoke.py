#!/usr/bin/env python3
"""IMAP/SMTP 冒烟脚本（零第三方依赖，Python 标准库）

在接入 DSH 之前，先验证一个邮箱的「登录 → 读信 → 带线程头回信 → 发附件」链路。
配置与 mailcli 兼容：读同一个 JSON 结构，也可以全部用环境变量覆盖。

配置来源（优先级从低到高）：
  1. --config 指定的 JSON（默认 ~/.mailcli.json；建议专用一份，如 ~/.mailcli-mailchat.json）
  2. 环境变量 MAILCLI_IMAP_HOST / MAILCLI_IMAP_PORT / MAILCLI_SMTP_HOST /
     MAILCLI_SMTP_PORT / MAILCLI_SSL / MAILCLI_USER / MAILCLI_PASSWORD / MAILCLI_FROM

准备（专用 QQ 邮箱，授权码不是登录密码）：
  mailcli --config ~/.mailcli-mailchat.json config preset qq
  mailcli --config ~/.mailcli-mailchat.json config set user <邮箱地址>
  mailcli --config ~/.mailcli-mailchat.json config set password <授权码>
  mailcli --config ~/.mailcli-mailchat.json config set from_addr <邮箱地址>

用法：
  python3 scripts/mail-smoke.py test
  python3 scripts/mail-smoke.py inbox --limit 5
  python3 scripts/mail-smoke.py reply --uid 123 --body "收到，这是测试回信" [--attach ./PROVIDER_GUIDE.md]
  python3 scripts/mail-smoke.py send --to me@example.com --subject "test" [--attach ./a.txt]

重点看 reply：发出的信在邮件客户端里应和来信**同一会话串**（靠 In-Reply-To/References），
并在主题里带 [dsh-test01] 标记——这两样就是我们插件未来的路由依据。
"""

from __future__ import annotations

import argparse
import imaplib
import json
import os
import re
import smtplib
import ssl
import sys
from email import message_from_bytes, policy
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path

ENV_MAP = {
    "imap_host": "MAILCLI_IMAP_HOST",
    "imap_port": "MAILCLI_IMAP_PORT",
    "smtp_host": "MAILCLI_SMTP_HOST",
    "smtp_port": "MAILCLI_SMTP_PORT",
    "ssl": "MAILCLI_SSL",
    "user": "MAILCLI_USER",
    "password": "MAILCLI_PASSWORD",
    "from_addr": "MAILCLI_FROM",
}

HEADER_FIELDS = "MESSAGE-ID FROM SUBJECT REFERENCES IN-REPLY-TO DATE AUTO-SUBMITTED PRECEDENCE RETURN-PATH"


def load_config(path: str) -> dict:
    config: dict = {}
    file = Path(path).expanduser()
    if file.exists():
        try:
            config = json.loads(file.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError) as error:
            raise SystemExit(f"无法读取配置 {file}: {error}")
    for key, env in ENV_MAP.items():
        value = os.environ.get(env)
        if value not in (None, ""):
            config[key] = value
    for key in ("imap_port", "smtp_port"):
        if key in config:
            config[key] = int(config[key])
    if isinstance(config.get("ssl"), str):
        config["ssl"] = config["ssl"].lower() in ("1", "true", "yes", "on")
    config.setdefault("imap_port", 993)
    config.setdefault("smtp_port", 465)
    config.setdefault("ssl", True)
    missing = [key for key in ("imap_host", "smtp_host", "user", "password") if not config.get(key)]
    if missing:
        raise SystemExit(
            "配置不完整，缺少: " + ", ".join(missing) + "\n"
            f"请用 --config 指定配置文件，或设置对应环境变量（见文件头说明）。"
        )
    config["from_addr"] = config.get("from_addr") or config["user"]
    return config


def open_imap(config: dict) -> imaplib.IMAP4:
    context = ssl.create_default_context()
    imap = imaplib.IMAP4_SSL(config["imap_host"], config["imap_port"], ssl_context=context)
    # 国内邮箱（163/126 等）要求登录后发送 IMAP ID，否则可能报 Unsafe Login。
    try:
        if "ID" not in imaplib.Commands:
            imaplib.Commands["ID"] = ("AUTH",)
        imap._simple_command(
            "ID",
            '("name" "dsh-mail-chat" "version" "0.1.0" "vendor" "dsh-mail-chat" "contact" "local")',
        )
    except Exception:
        pass
    imap.login(config["user"], config["password"])
    return imap


def open_smtp(config: dict) -> smtplib.SMTP:
    context = ssl.create_default_context()
    if config["ssl"]:
        smtp: smtplib.SMTP = smtplib.SMTP_SSL(config["smtp_host"], config["smtp_port"], context=context)
    else:
        smtp = smtplib.SMTP(config["smtp_host"], config["smtp_port"])
        smtp.starttls(context=context)
    smtp.login(config["user"], config["password"])
    return smtp


def decode(value: bytes | str | None) -> str:
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return value


def fetch_header(imap: imaplib.IMAP4, uid: str):
    status, data = imap.uid("fetch", uid, f"(BODY.PEEK[HEADER.FIELDS ({HEADER_FIELDS})])")
    if status != "OK" or not data or not isinstance(data[0], tuple):
        raise SystemExit(f"读取邮件头失败：{status} {data!r}")
    return message_from_bytes(data[0][1], policy=policy.default)


def attach_files(message: EmailMessage, files: list[str]) -> None:
    for file in files or []:
        path = Path(file).expanduser()
        if not path.is_file():
            raise SystemExit(f"附件不存在: {path}")
        data = path.read_bytes()
        maintype = "application"
        subtype = "octet-stream"
        guess = {
            ".txt": ("text", "plain"),
            ".log": ("text", "plain"),
            ".md": ("text", "markdown"),
            ".json": ("application", "json"),
            ".csv": ("text", "csv"),
            ".png": ("image", "png"),
            ".jpg": ("image", "jpeg"),
            ".jpeg": ("image", "jpeg"),
            ".pdf": ("application", "pdf"),
            ".zip": ("application", "zip"),
        }.get(path.suffix.lower())
        if guess:
            maintype, subtype = guess
        message.add_attachment(data, maintype=maintype, subtype=subtype, filename=path.name)


def send_message(config: dict, message: EmailMessage) -> str:
    message_id = message["Message-ID"]
    with open_smtp(config) as smtp:
        # 不传 to_addrs 时 smtplib 自动从 To/Cc/Bcc 头取收件人
        smtp.send_message(message, from_addr=config["from_addr"])
    return message_id


# ------------------------------------------------------------------ commands


def command_test(config: dict, args) -> None:
    imap = open_imap(config)
    status, data = imap.select("INBOX")
    if status != "OK":
        raise SystemExit(f"打开 INBOX 失败：{status} {data!r}")
    print(f"IMAP 登录成功：{config['user']} @ {config['imap_host']}:{config['imap_port']}")
    print(f"INBOX 当前邮件数：{int(data[0]) if data and data[0] else 0}")
    imap.logout()

    with open_smtp(config) as smtp:
        code, reply = smtp.noop()
    print(f"SMTP 登录成功：{config['smtp_host']}:{config['smtp_port']}（NOOP {code}）")
    print("链路 OK。下一步：inbox → reply，检查回信是否与来信同串。")


def command_inbox(config: dict, args) -> None:
    imap = open_imap(config)
    status, _ = imap.select("INBOX")
    if status != "OK":
        raise SystemExit("打开 INBOX 失败")
    status, data = imap.uid("search", None, "ALL")
    if status != "OK":
        raise SystemExit(f"搜索邮件失败：{status}")
    uids = decode(data[0]).split()[-args.limit:]
    print(f"INBOX 最近 {len(uids)} 封：")
    for uid in reversed(uids):
        header = fetch_header(imap, uid)
        subject = header.get("Subject", "(无主题)")
        sender = header.get("From", "?")
        date = header.get("Date", "?")
        message_id = header.get("Message-ID", "?")
        print(f"  uid={uid} [{date}]")
        print(f"     From: {sender}")
        print(f"     Subject: {subject}")
        print(f"     Message-ID: {message_id}")
    imap.logout()
    print("\nreply 时用上面的 uid（建议挑一封你自己的测试来信）。")


def command_reply(config: dict, args) -> None:
    imap = open_imap(config)
    imap.select("INBOX")
    original = fetch_header(imap, args.uid)
    imap.logout()

    original_message_id = (original.get("Message-ID") or "").strip()
    if not original_message_id:
        raise SystemExit("这封邮件没有 Message-ID，无法建立线程，请换一封。")

    references = (original.get("References") or "").strip()
    references = f"{references} {original_message_id}".strip() if references else original_message_id

    subject = (original.get("Subject") or "(无主题)").strip()
    subject = re.sub(r"^(?:re|回复)\s*[:：]\s*", "", subject, flags=re.IGNORECASE)
    tag = "[dsh-test01]"
    subject = f"Re: {subject} {tag}" if tag not in subject else f"Re: {subject}"

    from_header = original.get("From")
    to_address = from_header.addresses[0].addr_spec if from_header else None
    if not to_address:
        raise SystemExit("解析不出原邮件发件人地址。")

    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = config["from_addr"]
    message["To"] = to_address
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = make_msgid(domain=config["from_addr"].split("@")[-1])
    message["In-Reply-To"] = original_message_id
    message["References"] = references
    message["Auto-Submitted"] = "auto-replied"
    message.set_content(args.body + "\n\n—— dsh-mail-chat 冒烟测试\n")
    attach_files(message, args.attach)

    sent_message_id = send_message(config, message)
    print(f"已回信给 {to_address}")
    print(f"  Subject: {subject}")
    print(f"  In-Reply-To: {original_message_id}")
    print(f"  References: {references}")
    print(f"  Message-ID: {sent_message_id}")
    if args.attach:
        print(f"  附件: {', '.join(args.attach)}")
    print("\n去邮件客户端确认：这封回信是否和原邮件在同一会话串里。")


def command_send(config: dict, args) -> None:
    message = EmailMessage()
    message["Subject"] = args.subject
    message["From"] = config["from_addr"]
    message["To"] = args.to
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = make_msgid(domain=config["from_addr"].split("@")[-1])
    message.set_content(args.body)
    attach_files(message, args.attach)
    sent_message_id = send_message(config, message)
    print(f"已发送到 {args.to}（Message-ID: {sent_message_id}）")


def main() -> int:
    parser = argparse.ArgumentParser(description="IMAP/SMTP 冒烟脚本（零依赖）")
    parser.add_argument("--config", default="~/.mailcli.json", help="mailcli 兼容的 JSON 配置文件")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("test", help="验证 IMAP/SMTP 登录").set_defaults(func=command_test)

    inbox = sub.add_parser("inbox", help="列出 INBOX 最近几封")
    inbox.add_argument("--limit", type=int, default=5)
    inbox.set_defaults(func=command_inbox)

    reply = sub.add_parser("reply", help="对指定 uid 的来信做带线程头的回信")
    reply.add_argument("--uid", required=True)
    reply.add_argument("--body", default="这是一封来自 mail-smoke 的测试回信。")
    reply.add_argument("--attach", action="append", default=[])
    reply.set_defaults(func=command_reply)

    send = sub.add_parser("send", help="发一封新邮件")
    send.add_argument("--to", required=True)
    send.add_argument("--subject", default="mail-smoke 测试信")
    send.add_argument("--body", default="hello from mail-smoke")
    send.add_argument("--attach", action="append", default=[])
    send.set_defaults(func=command_send)

    args = parser.parse_args()
    config = load_config(args.config)
    try:
        args.func(config, args)
    except (imaplib.IMAP4.error, smtplib.SMTPException, OSError) as error:
        print(f"\n出错了：{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

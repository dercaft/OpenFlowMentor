"""Offline regression tests for session parsing and DeepSeek canvas features."""

import json
import os
import sqlite3
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.error import URLError
from urllib.parse import quote
from unittest.mock import patch

from server import (
    APIError,
    MAX_MIND_MAP_DEPTH,
    MAX_MIND_MAP_LABEL,
    MAX_MIND_MAP_NODES,
    MAX_CANVAS_RESTORE_BYTES,
    SCHEMA,
    Config,
    Handler,
    Service,
    canvas_payload,
    encode_mind_map,
    json_bytes,
    parse_canvas_completion,
    parse_session,
)


class CanvasCompletionTests(unittest.TestCase):
    def parse(self, result, key="analysis"):
        completion = parse_canvas_completion(json.dumps(result), key)
        mind_map = json.loads(completion.mind_map)
        self.assertEqual(encode_mind_map(mind_map), completion.mind_map)
        return completion.text, mind_map

    def test_keeps_canonical_chat_reply(self):
        mind_map = {"label": "数据库", "children": [{"label": "索引", "children": []}]}
        self.assertEqual(self.parse({"answer": "索引可以加快搜索。", "mindMap": mind_map}, "answer"), (
            "索引可以加快搜索。", mind_map,
        ))

    def test_normalizes_fenced_import_with_alternate_fields(self):
        result = {
            "summary": "  梳理事务和索引。  ",
            "mind_map": {
                "title": "  数据库  ",
                "branches": [{"name": "事务"}, {"label": "索引", "children": None, "id": 42}],
                "color": "red",
            },
        }
        answer = f"\n```json\n{json.dumps(result, ensure_ascii=False)}\n```\n"
        completion = parse_canvas_completion(answer, "analysis")
        self.assertEqual(completion.text, "梳理事务和索引。")
        self.assertEqual(json.loads(completion.mind_map), {
            "label": "数据库",
            "children": [{"label": "事务", "children": []}, {"label": "索引", "children": []}],
        })

    def test_truncates_overlong_labels_and_excess_nodes(self):
        root = {
            "label": "长" * (MAX_MIND_MAP_LABEL + 25),
            "children": [{"label": f"分支 {index}"} for index in range(MAX_MIND_MAP_NODES + 5)],
        }
        _, mind_map = self.parse({"analysis": "摘要", "mindMap": root})
        self.assertEqual(mind_map["label"], "长" * MAX_MIND_MAP_LABEL)
        self.assertEqual(len(mind_map["children"]), MAX_MIND_MAP_NODES - 1)
        self.assertEqual(mind_map["children"][0], {"label": "分支 0", "children": []})

    def test_truncates_excess_depth(self):
        root = {"label": "末尾"}
        for level in range(MAX_MIND_MAP_DEPTH, 0, -1):
            root = {"label": f"第 {level} 层", "children": [root]}
        _, node = self.parse({"analysis": "摘要", "mindMap": root})
        for level in range(1, MAX_MIND_MAP_DEPTH + 1):
            self.assertEqual(node["label"], f"第 {level} 层")
            if level < MAX_MIND_MAP_DEPTH:
                node, = node["children"]
        self.assertEqual(node["children"], [])

    def test_rejects_missing_summary_or_root(self):
        invalid = [
            {"mindMap": {"label": "主题"}},
            {"analysis": "  ", "mindMap": {"label": "主题"}},
            {"analysis": "摘要", "mindMap": None},
            {"analysis": "摘要", "mindMap": {"children": [{"label": "分支"}]}},
            {"analysis": "摘要", "mindMap": {"label": "  "}},
        ]
        for result in invalid:
            with self.subTest(result=result), self.assertRaises((ValueError, APIError)):
                parse_canvas_completion(json.dumps(result), "analysis")

    def test_validates_optional_views_independently(self):
        completion = parse_canvas_completion(json.dumps({
            "analysis": "摘要",
            "mindMap": {"label": "主题"},
            "workflow": {"label": "过程", "children": 12},
            "knowledge_map": {"label": "概念", "children": [{"name": "子概念"}]},
        }), "analysis")
        self.assertIsNone(completion.workflow)
        self.assertEqual(json.loads(completion.knowledge_map), {
            "label": "概念", "children": [{"label": "子概念", "children": []}],
        })

    def test_drops_duplicate_views_with_different_headings_and_prefixes(self):
        completion = parse_canvas_completion(json.dumps({
            "analysis": "摘要",
            "mindMap": {"label": "学习概念"},
            "workflow": {"label": "过程", "children": [{"label": "１．准备"}, {"label": "第 2 步：验证"}]},
            "knowledgeMap": {"label": "概念", "children": [{"label": "验证"}, {"label": "准备"}]},
        }), "analysis")
        self.assertIsNone(completion.workflow)
        self.assertIsNone(completion.knowledge_map)


class AppOriginTests(unittest.TestCase):
    def test_config_accepts_only_explicit_https_aliases(self):
        with patch.dict(os.environ, {
            "APP_ORIGIN": "https://192.0.2.10",
            "APP_ORIGIN_ALIASES": "https://APP.EXAMPLE.COM:443/, https://demo.example:8443",
        }, clear=True):
            config = Config.from_env()
            self.assertEqual(config.origin, "https://192.0.2.10")
            self.assertEqual(config.origin_aliases, ("https://app.example.com", "https://demo.example:8443"))
            for invalid in ("https://*.example", "https://demo.example/path", "http://demo.example"):
                with self.subTest(invalid=invalid), patch.dict(os.environ, {"APP_ORIGIN_ALIASES": invalid}):
                    with self.assertRaisesRegex(ValueError, "APP_ORIGIN_ALIASES"):
                        Config.from_env()

    def test_each_public_host_requires_matching_origin_and_https(self):
        with TemporaryDirectory() as name:
            config = Config(
                "127.0.0.1", 0, "https://192.0.2.10",
                Path(name) / "notes.sqlite3", "", "", "test-model", ("https://app.example.com",),
            )
            with Service(config) as service:
                thread = Thread(target=service.serve_forever, daemon=True)
                thread.start()
                try:
                    self.check_requests(service)
                finally:
                    service.shutdown()
                    thread.join()

    def check_requests(self, service):
        primary = "192.0.2.10"
        alias = "app.example.com"
        cases = (
            ({}, 200),
            ({"Host": primary, "Origin": f"https://{primary}", "X-Forwarded-Proto": "https"}, 200),
            ({"Host": f"{alias}:443", "Origin": f"https://{alias}", "X-Forwarded-Proto": "https"}, 200),
            ({"Host": alias, "Origin": f"https://{primary}", "X-Forwarded-Proto": "https"}, 403),
            ({"Host": alias, "Origin": f"https://{alias}", "X-Forwarded-Proto": "http"}, 400),
            ({"Host": alias}, 400),
            ({"Host": f"other.{alias}", "X-Forwarded-Proto": "https"}, 400),
        )
        for headers, status in cases:
            connection = HTTPConnection(*service.server_address, timeout=3)
            try:
                connection.request("GET", "/api/health", headers=headers)
                response = connection.getresponse()
                response.read()
                self.assertEqual(response.status, status, headers)
            finally:
                connection.close()


class CanvasImportTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        config = Config("127.0.0.1", 0, "", Path(directory.name) / "notes.sqlite3", "", "test-key", "test-model")
        self.service = Service(config)
        self.addCleanup(self.service.server_close)
        thread = Thread(target=self.service.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.service.shutdown)
        self.connection = HTTPConnection(*self.service.server_address, timeout=3)
        self.addCleanup(self.connection.close)
        self.headers = {"Content-Type": "application/json"}
        self.connection.request("POST", "/api/auth/register", json_bytes({
            "username": "import-test", "password": "local-test-password",
        }), self.headers)
        response = self.connection.getresponse()
        self.assertEqual(response.status, 201)
        self.headers["Cookie"] = response.getheader("Set-Cookie").partition(";")[0]
        response.read()

    def analyze(self, content):
        return self.request_json("POST", "/api/canvases/analyze", {
            "title": "学习内容", "content": content, "format": "markdown",
        })

    def source_canvas(self, content="# 会话\n\n## User\n事务需要满足一致性。\n\n## Assistant\n操作应整体提交。"):
        answer = json.dumps({
            "analysis": "会话讨论事务的性质。",
            "mindMap": {"label": "事务", "children": []},
            "workflow": None,
            "knowledgeMap": None,
        }, ensure_ascii=False)
        with patch.object(Handler, "call_deepseek", return_value=(answer, "test-model")):
            status, result = self.analyze(content)
        self.assertEqual(status, 201)
        return result["canvas"]

    def run_module(self, canvas, module, data=None):
        return self.request_json("POST", f"/api/modules/{module}", {
            "canvasId": canvas["id"], **(data or {}),
        })

    def parse_session(self, content, source_format, filename="session"):
        return self.request_json("POST", "/api/session/parse", {
            "content": content, "format": source_format, "filename": filename,
        })

    def request_json(self, method, path, data=None):
        body = json_bytes(data) if data is not None else None
        self.connection.request(method, path, body, self.headers)
        response = self.connection.getresponse()
        return response.status, json.loads(response.read())

    def list_canvases(self):
        status, result = self.request_json("GET", "/api/canvases")
        self.assertEqual(status, 200)
        return result["canvases"]

    def legacy_canvas(self, **data):
        status, result = self.request_json("POST", "/api/canvases/restore", {
            "title": "画布二",
            "mindMap": {"label": "事务", "children": []},
            "analysis": "讨论一个事务的基本性质。",
            "turns": [{"question": "如何提交事务？", "answer": "确认变更后提交。"}],
            **data,
        })
        self.assertEqual(status, 201)
        canvas = result["canvas"]
        return f'/api/canvases/{canvas["id"]}', canvas

    def test_regenerates_distinct_views_from_existing_legacy_canvas(self):
        url, legacy = self.legacy_canvas()
        self.assertIsNone(legacy["source"])
        self.assertIsNone(legacy["workflow"])
        self.assertIsNone(legacy["knowledgeMap"])
        result_json = json.dumps({
            "workflow": {"label": "写入事务", "children": [{"label": "开启事务"}, {"label": "提交变更"}]},
            "knowledgeMap": {"label": "事务机制", "children": [{"label": "原子性"}]},
        })
        with patch.object(Handler, "call_deepseek", return_value=(result_json, "test-model")) as complete:
            status, result = self.request_json("POST", f"{url}/regenerate-views", {})
        self.assertEqual(status, 200)
        complete.assert_called_once()
        model_context = json.loads(complete.call_args.args[0][-1]["content"])
        self.assertEqual(model_context["mindMap"], legacy["mindMap"])
        self.assertEqual(model_context["analysis"], legacy["analysis"])
        self.assertEqual(model_context["history"], [{"question": "如何提交事务？", "answer": "确认变更后提交。"}])

        rebuilt = result["canvas"]
        self.assertEqual(result["model"], "test-model")
        self.assertEqual([step["label"] for step in rebuilt["workflow"]["children"]], ["开启事务", "提交变更"])
        self.assertEqual([concept["label"] for concept in rebuilt["knowledgeMap"]["children"]], ["原子性"])
        for field in ("id", "title", "mindMap", "analysis", "source", "turns"):
            self.assertEqual(rebuilt[field], legacy[field])
        self.assertEqual(self.request_json("GET", url), (200, {"canvas": rebuilt}))

    def test_regeneration_retries_duplicate_outputs_using_saved_source(self):
        url, _ = self.legacy_canvas(source="原文：开启事务，验证数据，再提交变更。")
        candidate = {"label": "事务", "children": [{"label": "开启事务"}]}
        duplicate = json.dumps({"workflow": candidate, "knowledgeMap": candidate})
        outline = (
            "摘要：事务整体提交。\n主题：事务\n分支：原子提交\n"
            "步骤：开启事务\n步骤：提交变更\n概念：原子性\n关联：一致性"
        )
        with patch.object(
            Handler, "call_deepseek", side_effect=[(duplicate, "test-model"), (outline, "test-model")],
        ) as complete:
            status, result = self.request_json("POST", f"{url}/regenerate-views", {})
        self.assertEqual(status, 200)
        self.assertEqual([call.kwargs["json_mode"] for call in complete.call_args_list], [True, False])
        for call in complete.call_args_list:
            self.assertEqual(json.loads(call.args[0][-1]["content"])["source"], "原文：开启事务，验证数据，再提交变更。")
        self.assertEqual(result["canvas"]["knowledgeMap"]["children"][0]["label"], "原子性")

    def test_regeneration_keeps_views_when_validation_fails_or_canvas_changes(self):
        existing = {"label": "事务", "children": [{"label": "事务概述", "children": []}]}
        url, legacy = self.legacy_canvas(workflow=existing, knowledgeMap=existing)
        with patch.object(Handler, "call_deepseek", return_value=("格式无效。", "test-model")):
            status, _ = self.request_json("POST", f"{url}/regenerate-views", {})
        self.assertEqual(status, 502)
        self.assertEqual(self.request_json("GET", url), (200, {"canvas": legacy}))

        def respond(*_, **__):
            with self.service.database() as db:
                db.execute("UPDATE canvases SET title = ?, revision = revision + 1 WHERE id = ?", ("用户新标题", legacy["id"]))
            return json.dumps({
                "workflow": {"label": "事务操作", "children": [{"label": "关闭事务"}]},
                "knowledgeMap": {"label": "事务原理", "children": [{"label": "持久性"}]},
            }), "test-model"

        with patch.object(Handler, "call_deepseek", side_effect=respond):
            status, _ = self.request_json("POST", f"{url}/regenerate-views", {})
        self.assertEqual(status, 409)
        self.assertEqual(self.request_json("GET", url), (200, {"canvas": {**legacy, "title": "用户新标题"}}))

    def test_regeneration_checks_login_ownership_and_saved_material_before_model_call(self):
        status, result = self.request_json("POST", "/api/canvases", {})
        self.assertEqual(status, 201)
        url = f'/api/canvases/{result["canvas"]["id"]}/regenerate-views'
        with patch.object(Handler, "call_deepseek") as complete:
            self.assertEqual(self.request_json("POST", url, {})[0], 400)
            del self.headers["Cookie"]
            self.assertEqual(self.request_json("POST", url, {})[0], 401)
            self.connection.request("POST", "/api/auth/register", json_bytes({
                "username": "other-student", "password": "other-local-password",
            }), self.headers)
            response = self.connection.getresponse()
            self.assertEqual(response.status, 201)
            self.headers["Cookie"] = response.getheader("Set-Cookie").partition(";")[0]
            response.read()
            self.assertEqual(self.request_json("POST", url, {})[0], 404)
        complete.assert_not_called()

    def test_import_persists_normalized_model_output(self):
        answer = (
            '以下是导图。\n```json\n'
            '{"summary":"事务保证一组操作整体完成。","mind_map":{"title":"事务"},'
            '"workflow":{"label":"执行事务","children":[{"label":"开启"},{"label":"提交"}]},'
            '"knowledgeMap":{"label":"事务","children":[{"label":"原子性"}]}}\n'
            '```\n以上是本次分析。'
        )
        with patch.object(Handler, "call_deepseek", return_value=(answer, "test-model")) as complete:
            status, result = self.analyze("## 问答\n事务是什么？")

        self.assertEqual(status, 201)
        self.assertEqual([call.kwargs["json_mode"] for call in complete.call_args_list], [True])
        self.assertEqual(result["model"], "test-model")
        canvas = result["canvas"]
        self.assertEqual(canvas["analysis"], "事务保证一组操作整体完成。")
        self.assertEqual(canvas["mindMap"]["label"], "事务")
        self.assertTrue(canvas["mindMap"]["sourceRefs"])
        self.assertEqual(canvas["source"], "## 问答\n事务是什么？")
        self.assertEqual(canvas["sourceFormat"], "markdown")
        self.assertEqual(canvas["sourceSegments"][0]["text"], "事务是什么？")
        self.assertTrue(canvas["sourceId"].startswith("src_"))
        self.assertEqual([step["label"] for step in canvas["workflow"]["children"]], ["开启", "提交"])
        self.assertEqual(canvas["knowledgeMap"]["children"][0]["label"], "原子性")
        canvas_url = f'/api/canvases/{canvas["id"]}'
        self.assertEqual(self.request_json("GET", canvas_url), (200, {"canvas": canvas}))
        status, result = self.request_json("POST", f"{canvas_url}/copy", {})
        self.assertEqual(status, 201)
        for field in ("mindMap", "workflow", "knowledgeMap", "analysis", "source", "sourceId", "sourceFormat", "sourceSegments"):
            self.assertEqual(result["canvas"][field], canvas[field])

    def test_import_retries_invalid_json_as_outline_and_saves_once(self):
        content = (
            "# 会话导出\n\n## 用户\n怎样在 Windows 找到学习笔记？\n\n"
            "## 助手\n在资源管理器中前往 `C:\\Users\\Student\\Notes`。"
        )
        invalid_json = r'{"analysis":"前往 C:\Users\Student\Notes。","mindMap":{"label":"学习笔记"}}'
        outline = (
            "摘要：在资源管理器里打开笔记目录。\n主题：学习笔记\n分支：查找目录\n子项：打开资源管理器\n"
            "步骤：打开资源管理器\n步骤细节：输入路径\n概念：文件路径\n关联：笔记目录"
        )

        def respond(messages, *, json_mode, **_):
            with self.service.database() as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM canvases").fetchone()[0], 0)
            model_context = json.loads(messages[-1]["content"])
            self.assertEqual(model_context["segments"][0]["text"], "怎样在 Windows 找到学习笔记？")
            return (invalid_json if json_mode else outline), "test-model"

        with patch.object(Handler, "call_deepseek", side_effect=respond) as complete:
            status, result = self.analyze(content)

        self.assertEqual(status, 201)
        self.assertEqual([call.kwargs["json_mode"] for call in complete.call_args_list], [True, False])
        canvas = result["canvas"]
        self.assertEqual(canvas["analysis"], "在资源管理器里打开笔记目录。")
        self.assertEqual(canvas["mindMap"]["label"], "学习笔记")
        self.assertEqual(canvas["mindMap"]["children"][0]["label"], "查找目录")
        self.assertTrue(canvas["mindMap"]["children"][0]["sourceRefs"])
        self.assertEqual(canvas["workflow"]["children"][0]["children"][0]["label"], "输入路径")
        self.assertEqual(canvas["knowledgeMap"]["children"][0]["children"][0]["label"], "笔记目录")
        self.assertEqual(self.list_canvases(), [canvas])

    def test_session_parse_preserves_json_speaker_time_and_utf16_positions(self):
        source = '{"title":"定位 🙂","messages":[{"role":"user","timestamp":"2026-12-16T10:00:00Z","content":"🙂\\n事务是什么？"}]}'
        first = parse_session(source, "json", "session.json")
        second = parse_session(source, "json", "renamed.json")
        self.assertEqual(first["sourceId"], second["sourceId"])
        self.assertEqual(first["segments"], second["segments"])
        segment = first["segments"][0]
        self.assertEqual(segment["text"], "🙂\n事务是什么？")
        self.assertEqual(segment["speaker"], "user")
        self.assertEqual(segment["timestamp"], "2026-12-16T10:00:00Z")
        self.assertEqual(segment["position"]["unit"], "utf16")
        self.assertEqual(segment["position"]["path"], "/messages/0/content")
        start = len(source[:source.index('"🙂\\n事务是什么？"')].encode("utf-16-le")) // 2
        end = start + len('"🙂\\n事务是什么？"'.encode("utf-16-le")) // 2
        self.assertEqual((segment["position"]["start"], segment["position"]["end"]), (start, end))

    def test_session_parse_markdown_text_empty_and_invalid_format(self):
        markdown = "# 会话\n\n## User [12:30]\n先看 👋 数据。\n\n## Assistant\n按来源回查。"
        parsed = parse_session(markdown, "markdown", "session.md")
        self.assertEqual(parsed["status"], "ready")
        self.assertEqual([segment["speaker"] for segment in parsed["segments"]], ["User", "Assistant"])
        for segment in parsed["segments"]:
            start, end = segment["position"]["start"], segment["position"]["end"]
            source_slice = markdown.encode("utf-16-le")
            text_slice = source_slice[start * 2:end * 2].decode("utf-16-le")
            self.assertIn(segment["text"], text_slice)
        plain = parse_session("[00:03] 用户：你好\n助手：你好！", "text", "session.txt")
        self.assertEqual([segment["speaker"] for segment in plain["segments"]], ["用户", "助手"])
        self.assertEqual(parse_session(" \n", "json")["status"], "empty")
        status, empty = self.parse_session("", "text")
        self.assertEqual(status, 200)
        self.assertEqual(empty["session"]["status"], "empty")
        status, invalid = self.parse_session("{bad", "json")
        self.assertEqual(status, 400)
        self.assertEqual(invalid["code"], "invalid_format")
        status, unsupported = self.parse_session("text", "csv")
        self.assertEqual(status, 400)
        self.assertEqual(unsupported["code"], "unsupported_format")

    def test_session_parse_json_array_items_have_exact_json_paths(self):
        source = '{"messages":[{"role":"user","content":[{"type":"text","text":"先检查 sourceId。"},{"type":"text","text":"再核对偏移。"}]}]}'
        parsed = parse_session(source, "json")
        self.assertEqual([item["position"]["path"] for item in parsed["segments"]], [
            "/messages/0/content/0/text", "/messages/0/content/1/text",
        ])
        for segment in parsed["segments"]:
            start, end = segment["position"]["start"], segment["position"]["end"]
            raw = source.encode("utf-16-le")[start * 2:end * 2].decode("utf-16-le")
            self.assertIn(json.dumps(segment["text"], ensure_ascii=False), raw)

    def test_context_pack_and_question_branch_preserve_parent_and_snapshot(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        first_answer = json.dumps({"answer": "事务需要保持状态一致。", "mindMap": {"label": "事务"}})
        with patch.object(Handler, "call_deepseek", return_value=(first_answer, "test-model")):
            status, first = self.request_json("POST", f'/api/canvases/{canvas["id"]}/chat', {
                "turnId": "turn-parent", "question": "事务为什么要一致？", "sourceRefs": [source_ref],
            })
        self.assertEqual(status, 200)
        parent = first["canvas"]["turns"][0]
        self.assertEqual(parent["status"], "succeeded")
        self.assertIsNotNone(parent["contextSnapshotId"])
        status, packed = self.run_module(canvas, "context.pack", {
            "parentTurnId": parent["id"], "sourceRefs": [f'turn_{parent["id"]}'],
        })
        self.assertEqual(status, 200)
        snapshot = packed["run"]["output"]["snapshot"]
        self.assertEqual(snapshot["parentTurn"]["id"], parent["id"])
        self.assertIn(f'turn_{parent["id"]}', snapshot["sourceRefs"])
        second_answer = json.dumps({"answer": "一致性来自共同提交状态。", "mindMap": {"label": "事务"}})
        with patch.object(Handler, "call_deepseek", return_value=(second_answer, "test-model")):
            status, second = self.request_json("POST", f'/api/canvases/{canvas["id"]}/chat', {
                "turnId": "turn-child", "question": "如何保证这个状态？", "parentTurnId": parent["id"],
                "sourceRefs": [f'turn_{parent["id"]}'],
            })
        self.assertEqual(status, 200)
        child = next(turn for turn in second["canvas"]["turns"] if turn["id"] == "turn-child")
        self.assertEqual(child["parentId"], parent["id"])
        self.assertEqual(child["sourceRefs"], [f'turn_{parent["id"]}'])
        self.assertIsNotNone(child["contextSnapshotId"])

    def test_question_branch_failure_keeps_snapshot_and_retry_succeeds(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        request = {
            "turnId": "retryable-turn", "question": "一致性如何实现？", "sourceRefs": [source_ref],
        }
        with patch.object(Handler, "call_deepseek", side_effect=APIError(502, "短暂故障。")):
            status, failed = self.request_json("POST", f'/api/canvases/{canvas["id"]}/chat', request)
        self.assertEqual(status, 502)
        self.assertEqual(failed["error"], "短暂故障。")
        with self.service.database() as db:
            turn = db.execute(
                "SELECT status, context_snapshot_id, source_refs FROM canvas_turns WHERE canvas_id = ? AND turn_id = ?",
                (canvas["id"], request["turnId"]),
            ).fetchone()
        self.assertEqual(turn["status"], "failed")
        self.assertIsNotNone(turn["context_snapshot_id"])
        self.assertEqual(json.loads(turn["source_refs"]), [source_ref])
        response = json.dumps({"answer": "通过事务提交实现。", "mindMap": {"label": "事务"}})
        with patch.object(Handler, "call_deepseek", return_value=(response, "test-model")):
            status, retried = self.request_json("POST", f'/api/canvases/{canvas["id"]}/chat', request)
        self.assertEqual(status, 200)
        turn = next(item for item in retried["canvas"]["turns"] if item["id"] == request["turnId"])
        self.assertEqual(turn["status"], "succeeded")
        self.assertEqual(turn["sourceRefs"], [source_ref])

    def test_canvas_node_context_is_snapshotted_and_returned_with_turn(self):
        canvas = self.source_canvas()
        anchor_ref = "node:mindMap:root:%E4%BA%8B%E5%8A%A1"
        answer = json.dumps({"answer": "事务的中心主题已选中。", "mindMap": {"label": "事务"}})
        with patch.object(Handler, "call_deepseek", return_value=(answer, "test-model")) as complete:
            status, result = self.request_json("POST", f'/api/canvases/{canvas["id"]}/chat', {
                "turnId": "anchored-question", "question": "解释选中的主题", "anchorRefs": [anchor_ref],
            })
        self.assertEqual(status, 200)
        turn = next(item for item in result["canvas"]["turns"] if item["id"] == "anchored-question")
        self.assertEqual(turn["anchorRefs"], [anchor_ref])
        self.assertIsNotNone(turn["contextSnapshotId"])
        context = json.loads(complete.call_args.args[0][-1]["content"])
        anchor = context["contextSnapshot"]["canvasAnchors"][0]
        self.assertEqual(anchor["id"], anchor_ref)
        self.assertEqual(anchor["kind"], "node")
        self.assertEqual(anchor["field"], "mindMap")
        self.assertEqual(anchor["path"], [])
        self.assertEqual(anchor["label"], "事务")
        self.assertTrue(anchor["sourceRefs"])

        with patch.object(Handler, "call_deepseek") as complete:
            status, stale = self.request_json("POST", f'/api/canvases/{canvas["id"]}/chat', {
                "turnId": "stale-anchor", "question": "使用旧上下文",
                "anchorRefs": ["node:mindMap:root:%E5%85%B3%E7%B3%BB"],
            })
        self.assertEqual(status, 409)
        self.assertIn("内容已改变", stale["error"])
        complete.assert_not_called()

    def test_workflow_knowledge_curve_context_keeps_both_paths_and_sources(self):
        canvas = self.source_canvas()
        ref = canvas["sourceSegments"][0]["segmentId"]
        step, concept = "先校验" + "📥" * 77, "事务" + "🧠" * 78
        status, _ = self.request_json("PATCH", f'/api/canvases/{canvas["id"]}', {
            "workflow": {"label": "导入流程", "children": [{"label": step, "children": [], "sourceRefs": [ref]}]},
            "knowledgeMap": {"label": "相关知识", "children": [{"label": concept, "children": [], "sourceRefs": [ref]}]},
        })
        self.assertEqual(status, 200)
        edge_ref = f"edge:workflow:0:knowledgeMap:0:{quote(step, safe='')}:{quote(concept, safe='')}"
        self.assertGreater(len(edge_ref), 512)
        status, packed = self.run_module(canvas, "context.pack", {"canvasAnchorRefs": [edge_ref]})
        self.assertEqual(status, 200, packed)
        snapshot = packed["run"]["output"]["snapshot"]
        self.assertEqual(snapshot["canvasAnchors"], [{
            "id": edge_ref, "kind": "edge", "fromField": "workflow", "fromPath": [0],
            "toField": "knowledgeMap", "toPath": [0], "label": f"{step} → {concept}", "sourceRefs": [ref],
        }])
        self.assertEqual(snapshot["sourceRefs"], [ref])

    def test_concept_proposal_requires_confirmation_and_expansion_is_incremental(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        proposal = {
            "nodes": [
                {"id": "tx", "kind": "concept", "label": "事务", "description": "一组操作的边界。",
                 "confidenceStatus": "supported", "sourceRefs": [source_ref]},
                {"id": "atomic", "kind": "concept", "label": "原子性", "description": "操作整体成功或失败。",
                 "confidenceStatus": "partial", "sourceRefs": [source_ref]},
                {"id": "unsupported", "label": "未证实概念", "sourceRefs": []},
            ],
            "relations": [{"source": "tx", "target": "atomic", "kind": "has_property", "label": "具有性质",
                           "sourceRefs": [source_ref]}],
        }
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(proposal), "test-model")):
            status, result = self.run_module(canvas, "concept.extract", {"goal": "理解事务", "sourceRefs": [source_ref]})
        run = result["run"]
        self.assertEqual(status, 200)
        self.assertEqual(run["status"], "awaiting_confirmation")
        self.assertEqual(len(run["output"]["nodes"]), 2)
        self.assertEqual(len(run["output"]["rejected"]), 1)
        _, data = self.request_json("GET", f'/api/canvases/{canvas["id"]}/learning-data')
        self.assertEqual(data["concepts"], [])
        status, confirmed = self.request_json("POST", f'/api/modules/runs/{run["id"]}/confirm', {"confirmed": True})
        self.assertEqual(status, 200)
        self.assertEqual(confirmed["run"]["status"], "succeeded")
        _, data = self.request_json("GET", f'/api/canvases/{canvas["id"]}/learning-data')
        self.assertEqual(len(data["concepts"]), 2)
        self.assertEqual(len(data["relations"]), 1)
        atomic = next(item for item in data["concepts"] if item["label"] == "原子性")
        expansion = {
            "nodes": [
                {"id": "old-atomic", "label": "原子性", "sourceRefs": [source_ref]},
                {"id": "new-isolation", "label": "隔离性", "sourceRefs": [source_ref]},
            ],
            "relations": [{"source": atomic["id"], "target": "new-isolation", "kind": "related_to",
                           "sourceRefs": [source_ref]}],
        }
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(expansion), "test-model")):
            status, expanded = self.run_module(canvas, "concept.expand", {
                "goal": "理解隔离性", "question": "它和原子性有什么关系？", "sourceRefs": [source_ref],
            })
        self.assertEqual(status, 200)
        self.assertTrue(expanded["run"]["output"]["incremental"])
        self.assertEqual(expanded["run"]["output"]["duplicateCount"], 1)
        self.assertEqual([item["label"] for item in expanded["run"]["output"]["nodes"]], ["隔离性"])
        self.assertEqual(len(expanded["run"]["output"]["relations"]), 1)
        status, rejected_confirm = self.request_json("POST", f'/api/modules/runs/{expanded["run"]["id"]}/confirm', {"confirmed": False})
        self.assertEqual(status, 200)
        self.assertEqual(rejected_confirm["run"]["status"], "dismissed")

    def test_explanation_widget_quiz_and_grade_keep_evidence_and_confirmation(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        explanation = {
            "steps": [{"title": "先明确边界", "explanation": "现有材料没有说明隔离级别。", "sourceRefs": []}],
            "examples": [{"title": "待核实例子", "content": "需要补充数据库实现细节。", "sourceRefs": []}],
            "conclusions": [{"text": "隔离级别有多种。", "sourceRefs": ["fabricated-ref"]}],
        }
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(explanation), "test-model")):
            status, result = self.run_module(canvas, "explain.generate", {
                "concept": "事务隔离", "learningGoal": "理解隔离级别", "learnerLevel": "初学者",
                "sourceRefs": [source_ref],
            })
        self.assertEqual(status, 200)
        output = result["run"]["output"]
        self.assertEqual(output["steps"][0]["confidenceStatus"], "needs_verification")
        self.assertEqual(output["examples"][0]["confidenceStatus"], "needs_verification")
        self.assertEqual(output["conclusions"][0]["sourceRefs"], [])
        self.assertEqual(output["sources"][0]["sourceRef"], source_ref)

        invalid_widget = {"widget": {"type": "run_code", "parameters": {"code": "alert(1)"}}}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(invalid_widget), "test-model")):
            _, failed_widget = self.run_module(canvas, "widget.compose", {
                "concept": "事务", "learningGoal": "理解事务", "sourceRefs": [source_ref],
            })
        self.assertEqual(failed_widget["run"]["status"], "failed")
        valid_widget = {"widget": {"type": "term_cards", "title": "事务卡片", "instructions": "翻看术语。",
            "parameters": {"cards": [{"term": "原子性", "definition": "整体提交或回滚。"}]},
            "sourceRefs": [source_ref]}}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(valid_widget), "test-model")):
            _, widget = self.run_module(canvas, "widget.compose", {
                "concept": "事务", "learningGoal": "认识事务", "sourceRefs": [source_ref],
            })
        self.assertEqual(widget["run"]["output"]["widget"]["type"], "term_cards")
        self.assertEqual(widget["run"]["output"]["widget"]["sourceRefs"], [source_ref])

        concept_result = {"nodes": [{"id": "atomic", "label": "原子性", "sourceRefs": [source_ref]}], "relations": []}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(concept_result), "test-model")):
            _, concept_run = self.run_module(canvas, "concept.extract", {"goal": "理解事务", "sourceRefs": [source_ref]})
        concept_run_id = concept_run["run"]["id"]
        self.request_json("POST", f'/api/modules/runs/{concept_run_id}/confirm', {"confirmed": True})
        _, data = self.request_json("GET", f'/api/canvases/{canvas["id"]}/learning-data')
        concept_id = data["concepts"][0]["id"]
        question = {"id": "q1", "prompt": "事务原子性说明什么？", "type": "short_answer", "choices": [],
            "correctAnswer": "整体成功或失败。", "explanation": "事务边界提供原子性。",
            "rubric": [{"criterion": "说出整体性", "points": 100, "description": "指出整体成功或失败。"}],
            "conceptIds": [concept_id], "sourceRefs": [source_ref]}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps({"questions": [question]}), "test-model")):
            _, quiz = self.run_module(canvas, "quiz.generate", {
                "conceptIds": [concept_id], "learningGoal": "解释事务", "difficulty": "基础",
                "count": 1, "sourceRefs": [source_ref],
            })
        grade_result = {"score": 85, "stepFeedback": [{"step": "说明事务边界", "feedback": "核心结论正确。", "score": 85}],
            "misconceptions": [], "practiceRecommendations": ["比较原子性和一致性。"],
            "graphUpdateSuggestions": {"nodes": [{"id": "durability", "label": "持久性", "description": "提交后结果可保留。",
                "sourceRefs": [source_ref]}], "relations": []}}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(grade_result), "test-model")):
            _, grade = self.run_module(canvas, "answer.grade", {
                "quizRunId": quiz["run"]["id"], "questionId": "q1", "answer": "整个事务要么完成要么失败。",
            })
        self.assertEqual(grade["run"]["status"], "awaiting_confirmation")
        _, before = self.request_json("GET", f'/api/canvases/{canvas["id"]}/learning-data')
        self.assertEqual([item["label"] for item in before["concepts"]], ["原子性"])
        self.request_json("POST", f'/api/modules/runs/{grade["run"]["id"]}/confirm', {"confirmed": True})
        _, after = self.request_json("GET", f'/api/canvases/{canvas["id"]}/learning-data')
        self.assertEqual({item["label"] for item in after["concepts"]}, {"原子性", "持久性"})

    def test_resource_search_reports_no_results_and_partial_provider_failure(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]

        class FakeResponse:
            def __init__(self, body):
                self.body = body
            def __enter__(self):
                return self
            def __exit__(self, *_):
                return False
            def read(self, _limit):
                return self.body

        class FakeOpener:
            def __init__(self, *, results):
                self.results = results
            def open(self, request, timeout):
                if "api.bilibili.com" in request.full_url:
                    return FakeResponse(json.dumps({"code": 0, "data": {"result": self.results}}).encode())
                if "video-results" in self.results:
                    return FakeResponse(b"no video renderer")
                raise URLError("search unavailable")

        with patch("server.build_opener", side_effect=lambda *_: FakeOpener(results=[])):
            _, empty = self.run_module(canvas, "resource.search", {
                "concept": "事务", "learningGoal": "了解事务", "sourceRefs": [source_ref],
            })
        self.assertEqual(empty["run"]["status"], "no_results")
        self.assertEqual(empty["run"]["output"]["items"], [])

        results = [{"bvid": "BV1ab411c7mD", "title": "事务学习指南", "duration": "12:30"}]
        with patch("server.build_opener", side_effect=lambda *_: FakeOpener(results=results)):
            _, partial = self.run_module(canvas, "resource.search", {
                "concept": "事务", "learningGoal": "了解事务", "sourceRefs": [source_ref],
            })
        run = partial["run"]
        self.assertEqual(run["status"], "partial")
        self.assertEqual(run["output"]["providers"]["bilibili"], "succeeded")
        self.assertEqual(run["output"]["providers"]["youtube"], "failed")
        item = run["output"]["items"][0]
        self.assertTrue(item["url"].startswith("https://www.bilibili.com/video/BV"))
        self.assertEqual(item["durationSeconds"], 750)
        self.assertEqual(item["sourceRefs"], [source_ref])

    def test_workflow_composes_dependencies_runs_topologically_and_restores_versions(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        workflow_output = {"goal": "检查并组织上下文", "nodes": [
            {"id": "second", "title": "保存上下文快照", "capability": "context.pack",
             "dependsOn": ["first"], "enabled": True, "sourceRefs": [source_ref], "input": {}},
            {"id": "first", "title": "准备上下文", "capability": "context.pack",
             "dependsOn": [], "enabled": True, "sourceRefs": [source_ref], "input": {}},
        ]}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(workflow_output), "test-model")):
            _, composed = self.run_module(canvas, "workflow.compose", {
                "goal": "检查并组织上下文", "capabilities": ["context.pack"], "sourceRefs": [source_ref],
            })
        workflow = composed["run"]["output"]["workflow"]
        self.assertEqual(workflow["nodes"][0]["title"], "保存上下文快照")
        _, listed = self.request_json("GET", f'/api/canvases/{canvas["id"]}/workflow')
        first_version = listed["workflow"]["version"]
        status, started = self.request_json("POST", f'/api/canvases/{canvas["id"]}/workflow/run', {})
        self.assertEqual(status, 202)
        run_id = started["runId"]
        run = None
        for _ in range(40):
            _, payload = self.request_json("GET", f'/api/modules/runs/{run_id}')
            run = payload["run"]
            if run["status"] != "running":
                break
            time.sleep(0.05)
        self.assertEqual(run["status"], "succeeded")
        self.assertTrue(all(item["status"] == "succeeded" for item in run["output"]["nodes"]))

        graph = listed["workflow"]
        update = {**graph, "goal": "已修改目标", "nodes": list(reversed(graph["nodes"]))}
        _, changed = self.request_json("PATCH", f'/api/canvases/{canvas["id"]}/workflow', {
            "version": graph["version"], "workflow": update,
        })
        self.assertNotEqual(changed["workflow"]["version"], first_version)
        _, restored = self.request_json("POST", f'/api/canvases/{canvas["id"]}/workflow/restore', {"version": first_version})
        self.assertGreater(restored["workflow"]["version"], changed["workflow"]["version"])
        self.assertEqual(restored["workflow"]["goal"], "检查并组织上下文")

    def test_workflow_pauses_for_graph_confirmation_then_resumes_dependent_steps(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        workflow_output = {"goal": "提取并检查概念", "nodes": [
            {"id": "inspect", "title": "整理上下文", "capability": "context.pack",
             "dependsOn": ["extract"], "enabled": True, "sourceRefs": [source_ref], "input": {}},
            {"id": "extract", "title": "提取概念", "capability": "concept.extract",
             "dependsOn": [], "enabled": True, "sourceRefs": [source_ref],
             "input": {"goal": "理解事务"}},
        ]}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(workflow_output), "test-model")):
            _, composed = self.run_module(canvas, "workflow.compose", {
                "goal": "提取并检查概念", "capabilities": ["context.pack", "concept.extract"],
                "sourceRefs": [source_ref],
            })
        concept_result = {"nodes": [{"id": "atomic", "label": "原子性", "description": "操作整体成功或失败。",
            "sourceRefs": [source_ref]}], "relations": []}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(concept_result), "test-model")):
            status, started = self.request_json("POST", f'/api/canvases/{canvas["id"]}/workflow/run', {})
            self.assertEqual(status, 202)
            run_id = started["runId"]
            run = None
            for _ in range(40):
                _, payload = self.request_json("GET", f'/api/modules/runs/{run_id}')
                run = payload["run"]
                if run["status"] != "running":
                    break
                time.sleep(0.05)
            self.assertEqual(run["status"], "waiting_input")
            concept_node = next(item for item in run["output"]["nodes"] if item["capability"] == "concept.extract")
            self.assertEqual(concept_node["status"], "awaiting_confirmation")
            context_node = next(item for item in run["output"]["nodes"] if item["capability"] == "context.pack")
            self.assertEqual(context_node["status"], "queued")
            _, before = self.request_json("GET", f'/api/canvases/{canvas["id"]}/learning-data')
            self.assertEqual(before["concepts"], [])

            status, confirmed = self.request_json("POST", f'/api/modules/runs/{run_id}/confirm', {
                "nodeId": concept_node["id"], "confirmed": True,
            })
            self.assertEqual(status, 200)
            self.assertIn(confirmed["run"]["status"], ("running", "succeeded"))
            run = confirmed["run"]
            for _ in range(40):
                _, payload = self.request_json("GET", f'/api/modules/runs/{run_id}')
                run = payload["run"]
                if run["status"] != "running":
                    break
                time.sleep(0.05)
        self.assertEqual(run["status"], "succeeded")
        context_node = next(item for item in run["output"]["nodes"] if item["capability"] == "context.pack")
        self.assertEqual(context_node["status"], "succeeded")
        _, after = self.request_json("GET", f'/api/canvases/{canvas["id"]}/learning-data')
        self.assertEqual([item["label"] for item in after["concepts"]], ["原子性"])

    def test_workflow_passes_confirmed_concepts_and_generated_questions_to_grading(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        workflow_output = {"goal": "学习并诊断事务原子性", "nodes": [
            {"id": "grade", "title": "判分", "capability": "answer.grade", "dependsOn": ["quiz"],
             "enabled": True, "sourceRefs": [source_ref], "input": {}},
            {"id": "quiz", "title": "生成练习", "capability": "quiz.generate", "dependsOn": ["extract"],
             "enabled": True, "sourceRefs": [source_ref], "input": {"count": 1, "difficulty": "基础"}},
            {"id": "extract", "title": "提取概念", "capability": "concept.extract", "dependsOn": [],
             "enabled": True, "sourceRefs": [source_ref], "input": {"goal": "理解事务原子性"}},
        ]}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(workflow_output), "test-model")):
            self.run_module(canvas, "workflow.compose", {
                "goal": "学习并诊断事务原子性",
                "capabilities": ["answer.grade", "quiz.generate", "concept.extract"],
                "sourceRefs": [source_ref],
            })
        concept_result = {"nodes": [{"id": "atomic", "kind": "concept", "label": "原子性",
            "description": "操作整体成功或失败。", "sourceRefs": [source_ref]}], "relations": []}
        quiz_template = {"questions": [{"id": "atomicity", "prompt": "事务原子性指什么？", "type": "short_answer",
            "choices": [], "correctAnswer": "事务中的操作整体成功或整体失败。", "explanation": "事务是一个整体。",
            "rubric": [{"criterion": "说明整体性", "points": 2, "description": "指出所有操作共同成功或失败。"},
                       {"criterion": "联系事务", "points": 3, "description": "说明这是事务的性质。"}],
            "conceptIds": [], "sourceRefs": [source_ref]}]}
        grade_result = {"score": 80, "stepFeedback": [{"step": "判断整体性", "feedback": "回答抓住了主要含义。", "score": 80}],
            "misconceptions": [], "practiceRecommendations": [], "graphUpdateSuggestions": {"nodes": [], "relations": []}}
        calls = []
        def workflow_response(messages, **_kwargs):
            calls.append(messages[0]["content"])
            instructions = messages[0]["content"]
            if "questions 数组" in instructions:
                result = json.loads(json.dumps(quiz_template))
                context = json.loads(messages[-1]["content"])
                result["questions"][0]["conceptIds"] = [item["id"] for item in context["concepts"]]
            elif "graphUpdateSuggestions" in instructions:
                result = grade_result
            else:
                result = concept_result
            return json.dumps(result), "test-model"
        with patch.object(Handler, "call_deepseek", side_effect=workflow_response):
            _, started = self.request_json("POST", f'/api/canvases/{canvas["id"]}/workflow/run', {})
            run_id = started["runId"]
            run = None
            for _ in range(40):
                _, payload = self.request_json("GET", f'/api/modules/runs/{run_id}')
                run = payload["run"]
                if run["status"] != "running":
                    break
                time.sleep(0.05)
            self.assertEqual(run["status"], "waiting_input")
            extract_node = next(node for node in run["output"]["nodes"] if node["capability"] == "concept.extract")
            self.assertEqual(extract_node["status"], "awaiting_confirmation")
            _, confirmed = self.request_json("POST", f'/api/modules/runs/{run_id}/confirm', {
                "nodeId": extract_node["id"], "confirmed": True,
            })
            run = confirmed["run"]
            for _ in range(40):
                _, payload = self.request_json("GET", f'/api/modules/runs/{run_id}')
                run = payload["run"]
                quiz_node = next(node for node in run["output"]["nodes"] if node["capability"] == "quiz.generate")
                if run["status"] != "running" and quiz_node["status"] != "queued":
                    break
                time.sleep(0.05)
            self.assertEqual(run["status"], "waiting_input")
            quiz_node = next(node for node in run["output"]["nodes"] if node["capability"] == "quiz.generate")
            self.assertEqual(quiz_node["status"], "succeeded")
            generated_question = quiz_node["output"]["result"]["questions"][0]
            self.assertEqual(generated_question["conceptIds"], [extract_node["output"]["result"]["nodes"][0]["id"]])
            grade_node = next(node for node in run["output"]["nodes"] if node["capability"] == "answer.grade")
            self.assertEqual(grade_node["status"], "waiting_input")

            _, saved_workflow = self.request_json("GET", f'/api/canvases/{canvas["id"]}/workflow')
            grade_node = next(node for node in saved_workflow["workflow"]["nodes"] if node["capability"] == "answer.grade")
            grade_node["input"]["answer"] = "所有操作作为一个整体一起成功或失败。"
            status, updated = self.request_json("PATCH", f'/api/canvases/{canvas["id"]}/workflow', {
                "version": saved_workflow["workflow"]["version"], "workflow": saved_workflow["workflow"],
            })
            self.assertEqual(status, 200)
            status, retry = self.request_json("POST", f'/api/canvases/{canvas["id"]}/workflow/run', {
                "startNodeId": grade_node["id"],
            })
            self.assertEqual(status, 202)
            grade_run_id = retry["runId"]
            grade_run = None
            for _ in range(40):
                _, payload = self.request_json("GET", f'/api/modules/runs/{grade_run_id}')
                grade_run = payload["run"]
                if grade_run["status"] != "running":
                    break
                time.sleep(0.05)
            self.assertEqual(grade_run["status"], "succeeded")
            grade_node = next(node for node in grade_run["output"]["nodes"] if node["id"] == grade_node["id"])
            self.assertEqual(grade_node["output"]["result"]["score"], 80)
        self.assertEqual(len(calls), 3)

    def test_workflow_cancellation_stops_late_results_from_being_published(self):
        canvas = self.source_canvas()
        source_ref = canvas["sourceSegments"][0]["segmentId"]
        workflow_output = {"goal": "解释事务", "nodes": [{
            "id": "explain", "title": "生成讲解", "capability": "explain.generate", "dependsOn": [],
            "enabled": True, "sourceRefs": [source_ref],
            "input": {"concept": "事务", "learningGoal": "了解事务"},
        }]}
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps(workflow_output), "test-model")):
            self.run_module(canvas, "workflow.compose", {
                "goal": "解释事务", "capabilities": ["explain.generate"], "sourceRefs": [source_ref],
            })
        started_call, release_call = Event(), Event()
        def blocked_response(*_args, **_kwargs):
            started_call.set()
            release_call.wait(3)
            return json.dumps({"steps": [{"title": "事务边界", "explanation": "操作作为整体提交。",
                "sourceRefs": [source_ref]}], "examples": [], "conclusions": []}), "test-model"
        with patch.object(Handler, "call_deepseek", side_effect=blocked_response):
            status, started = self.request_json("POST", f'/api/canvases/{canvas["id"]}/workflow/run', {})
            self.assertEqual(status, 202)
            run_id = started["runId"]
            self.assertTrue(started_call.wait(2))
            status, cancelled = self.request_json("POST", f'/api/canvases/{canvas["id"]}/workflow/cancel', {
                "runId": run_id,
            })
            self.assertEqual(status, 200)
            release_call.set()
            final_run = None
            for _ in range(40):
                _, payload = self.request_json("GET", f'/api/modules/runs/{run_id}')
                final_run = payload["run"]
                if final_run["status"] == "cancelled":
                    break
                time.sleep(0.05)
        self.assertEqual(final_run["status"], "cancelled")
        self.assertEqual(final_run["output"]["nodes"][0]["status"], "cancelled")

    def test_session_analyze_validates_refs_and_preserves_them_on_regeneration_and_chat(self):
        content = "## User\n事务是什么？\n\n## Assistant\n保证原子性。"
        parsed = parse_session(content, "markdown")
        fake_ref = "seg_" + "0" * 24 + "_2_5"
        response = json.dumps({
            "analysis": "事务特征。",
            "mindMap": {"label": "事务", "sourceRefs": [fake_ref], "children": [
                {"label": "原子性", "sourceRefs": [parsed["segments"][1]["segmentId"]], "children": []},
            ]},
        })
        with patch.object(Handler, "call_deepseek", return_value=(response, "test-model")):
            status, result = self.analyze(content)
        self.assertEqual(status, 201)
        canvas = result["canvas"]
        self.assertNotIn(fake_ref, canvas["mindMap"]["sourceRefs"])
        self.assertIn(canvas["sourceSegments"][1]["segmentId"], canvas["mindMap"]["children"][0]["sourceRefs"])
        with patch.object(Handler, "call_deepseek", return_value=(json.dumps({
            "workflow": {"label": "执行事务", "children": [{
                "label": "提交变更", "sourceRefs": [canvas["sourceSegments"][1]["segmentId"]], "children": [],
            }]},
            "knowledgeMap": {"label": "事务机制", "children": [{
                "label": "整体提交", "sourceRefs": [fake_ref], "children": [],
            }]},
        }), "test-model")) as complete:
            status, regenerated = self.request_json("POST", f'/api/canvases/{canvas["id"]}/regenerate-views', {})
        self.assertEqual(status, 200)
        regeneration_context = json.loads(complete.call_args.args[0][-1]["content"])
        self.assertEqual(len(regeneration_context["sourceSegments"]), 2)
        valid_ids = {segment["segmentId"] for segment in canvas["sourceSegments"]}
        for view in (regenerated["canvas"]["workflow"], regenerated["canvas"]["knowledgeMap"]):
            for node in (view, *view["children"]):
                self.assertTrue(set(node.get("sourceRefs", [])) <= valid_ids)
        chat_response = json.dumps({
            "answer": "事务要求整体一致。",
            "mindMap": {"label": "事务", "children": [{
                "label": "一致性", "sourceRefs": [canvas["sourceSegments"][1]["segmentId"]], "children": [],
            }]},
        })
        with patch.object(Handler, "call_deepseek", return_value=(chat_response, "test-model")):
            status, chatted = self.request_json("POST", f'/api/canvases/{canvas["id"]}/chat', {
                "question": "为什么要一致？", "turnId": "source-ref-chat",
            })
        self.assertEqual(status, 200)
        labels = {node["label"]: node for node in chatted["canvas"]["mindMap"]["children"]}
        self.assertIn("一致性", labels)
        self.assertEqual(labels["一致性"]["sourceRefs"], [canvas["sourceSegments"][1]["segmentId"]])

    def test_import_leaves_no_canvas_after_two_invalid_responses(self):
        with patch.object(Handler, "call_deepseek", return_value=("输出无法解析。", "test-model")) as complete:
            status, _ = self.analyze("## 问答\n事务是什么？")

        self.assertEqual(status, 502)
        self.assertEqual([call.kwargs["json_mode"] for call in complete.call_args_list], [True, False])
        self.assertEqual(self.list_canvases(), [])

    def test_import_preserves_provider_rate_limit_without_retry(self):
        with patch.object(Handler, "call_deepseek", side_effect=APIError(429, "DeepSeek 请求频繁。")) as complete:
            status, result = self.analyze("## 问答\n事务是什么？")

        self.assertEqual(status, 429)
        self.assertEqual(result["error"], "DeepSeek 请求频繁。")
        self.assertEqual([call.kwargs["json_mode"] for call in complete.call_args_list], [True])
        self.assertEqual(self.list_canvases(), [])

    def test_chat_preserves_edited_views_on_missing_proposal_and_deduplicates_turn(self):
        status, result = self.request_json("POST", "/api/canvases", {})
        self.assertEqual(status, 201)
        blank = result["canvas"]
        self.assertIsNone(blank["source"])
        self.assertIsNone(blank["workflow"])
        self.assertIsNone(blank["knowledgeMap"])
        canvas_url = f'/api/canvases/{blank["id"]}'
        first_reply = json.dumps({
            "answer": "事务可以整体提交。",
            "mindMap": {"label": "事务"},
            "workflow": {"label": "执行事务", "children": [{"label": "开启"}]},
            "knowledgeMap": {"label": "事务", "children": [{"label": "原子性"}]},
        })
        next_reply = json.dumps({
            "answer": "事务还要提交。",
            "mindMap": {"label": "事务", "children": [{"label": "提交"}]},
            "workflow": {"label": "执行事务", "children": [{"label": "提交"}]},
            "knowledgeMap": None,
        })
        with patch.object(
            Handler, "call_deepseek", side_effect=[(first_reply, "test-model"), (next_reply, "test-model")],
        ) as complete:
            status, first = self.request_json("POST", f"{canvas_url}/chat", {"turnId": "first", "question": "如何开启？"})
            self.assertEqual(status, 200)
            edited_knowledge = {"label": "事务", "children": [{"label": "一致性", "children": []}]}
            status, edited = self.request_json("PATCH", canvas_url, {"knowledgeMap": edited_knowledge})
            self.assertEqual(status, 200)
            self.assertEqual(edited["canvas"]["workflow"], first["canvas"]["workflow"])
            next_turn = {"turnId": "second", "question": "下一步是什么？"}
            status, second = self.request_json("POST", f"{canvas_url}/chat", next_turn)
            self.assertEqual(status, 200)
            self.assertEqual(self.request_json("POST", f"{canvas_url}/chat", next_turn), (200, second))
        self.assertEqual(complete.call_count, 2)
        model_context = json.loads(complete.call_args.args[0][-1]["content"])
        self.assertEqual(model_context["knowledgeMap"], edited_knowledge)
        self.assertEqual(second["canvas"]["knowledgeMap"], edited_knowledge)
        self.assertEqual([step["label"] for step in second["canvas"]["workflow"]["children"]], ["开启", "提交"])
        self.assertEqual([turn["id"] for turn in second["canvas"]["turns"]], ["first", "second"])

    def test_restores_exported_canvas_with_new_identity_and_original_content(self):
        leaf = {"label": "事务", "children": []}
        canvas = {
            "id": "foreign-id", "title": "事务学习", "analysis": "  分析结果  ",
            "source": "## 原始对话\n", "mindMap": leaf, "workflow": leaf, "knowledgeMap": leaf,
            "turns": [
                {"id": "foreign-turn", "question": "事务" * 2000, "answer": "  整体提交。  "}
                for _ in range(100)
            ],
        }
        with patch.object(Handler, "call_deepseek") as complete:
            status, result = self.request_json("POST", "/api/canvases/restore", canvas)
        complete.assert_not_called()
        self.assertEqual(status, 201)
        restored = result["canvas"]
        for field in ("title", "analysis", "source", "mindMap", "workflow", "knowledgeMap"):
            self.assertEqual(restored[field], canvas[field])
        self.assertNotEqual(restored["id"], canvas["id"])
        self.assertEqual(len({turn["id"] for turn in restored["turns"]}), 100)
        self.assertTrue(all(turn["id"] != "foreign-turn" for turn in restored["turns"]))
        self.assertEqual(
            [(turn["question"], turn["answer"]) for turn in restored["turns"]],
            [(turn["question"], turn["answer"]) for turn in canvas["turns"]],
        )
        self.assertEqual(self.list_canvases(), [restored])

    def test_restore_rejects_invalid_or_oversized_backups_without_creating_canvas(self):
        status, _ = self.request_json("POST", "/api/canvases/restore", {
            "title": "坏画布", "turns": [{"question": "有效问题", "answer": ""}],
        })
        self.assertEqual(status, 400)
        self.connection.request(
            "POST", "/api/canvases/restore",
            headers={**self.headers, "Content-Length": str(MAX_CANVAS_RESTORE_BYTES + 1)},
        )
        response = self.connection.getresponse()
        self.assertEqual(response.status, 413)
        response.read()
        self.assertEqual(self.list_canvases(), [])

    def test_demo_opens_as_an_editable_canvas_and_preserves_deletion(self):
        open_url = "/api/canvases/demo/open"
        seed = {
            "title": "演示画布",
            "analysis": "事务示例",
            "source": "一次完成事务的流程",
            "mindMap": {"label": "事务", "children": []},
            "workflow": {"label": "执行事务", "children": []},
            "knowledgeMap": {"label": "原子性", "children": []},
            "turns": [{"question": "如何提交？", "answer": "确认变更后提交。"}],
        }
        with patch.object(Handler, "call_deepseek") as complete:
            status, opened = self.request_json("POST", open_url, seed)
            self.assertEqual(status, 201)
            demo = opened["canvas"]
            self.assertIs(demo["isDemo"], True)
            for key in ("title", "analysis", "source", "mindMap", "workflow", "knowledgeMap"):
                self.assertEqual(demo[key], seed[key])
            self.assertEqual(demo["turns"][0]["question"], seed["turns"][0]["question"])
            self.assertEqual(self.list_canvases(), [demo])

            canvas_url = f'/api/canvases/{demo["id"]}'
            status, updated = self.request_json("PATCH", canvas_url, {"title": "我的事务练习"})
            self.assertEqual(status, 200)
            self.assertEqual(updated["canvas"]["title"], "我的事务练习")
            self.assertIs(updated["canvas"]["isDemo"], True)
            self.assertEqual(self.request_json("GET", canvas_url), (200, updated))
            self.assertEqual(self.request_json("POST", open_url, seed), (200, updated))

            status, copied = self.request_json("POST", f"{canvas_url}/copy", {})
            self.assertEqual(status, 201)
            self.assertFalse(copied["canvas"].get("isDemo"))
            self.assertEqual(copied["canvas"]["turns"], demo["turns"])
            self.assertEqual(copied["canvas"]["title"], "我的事务练习（副本）")

            self.assertEqual(self.request_json("DELETE", canvas_url), (200, {"ok": True}))
            self.assertEqual(self.request_json("GET", canvas_url)[0], 404)
            self.assertEqual(self.request_json("POST", open_url, seed)[0], 410)
            self.assertEqual(self.request_json("GET", "/api/canvases"), (200, {
                "canvases": [copied["canvas"]], "demoDeleted": True,
            }))

            status, recreated = self.request_json("POST", open_url, {**seed, "recreate": True})
            self.assertEqual(status, 201)
            self.assertNotEqual(recreated["canvas"]["id"], demo["id"])
            self.assertIs(recreated["canvas"]["isDemo"], True)
            self.assertNotIn("demoDeleted", self.request_json("GET", "/api/canvases")[1])
        complete.assert_not_called()

    def test_demo_is_private_to_its_account(self):
        open_url = "/api/canvases/demo/open"
        seed = {"title": "演示画布", "mindMap": {"label": "事务", "children": []}}
        status, first = self.request_json("POST", open_url, seed)
        self.assertEqual(status, 201)

        first_cookie = self.headers.pop("Cookie")
        self.assertEqual(self.request_json("POST", open_url, seed)[0], 401)
        self.connection.request("POST", "/api/auth/register", json_bytes({
            "username": "second-student", "password": "second-local-password",
        }), self.headers)
        response = self.connection.getresponse()
        self.assertEqual(response.status, 201)
        self.headers["Cookie"] = response.getheader("Set-Cookie").partition(";")[0]
        response.read()

        self.assertEqual(self.list_canvases(), [])
        first_canvas_url = f'/api/canvases/{first["canvas"]["id"]}'
        self.assertEqual(self.request_json("GET", first_canvas_url)[0], 404)
        self.assertEqual(self.request_json("DELETE", first_canvas_url)[0], 404)
        status, second = self.request_json("POST", open_url, seed)
        self.assertEqual(status, 201)
        self.assertNotEqual(first["canvas"]["id"], second["canvas"]["id"])
        self.assertEqual(self.list_canvases(), [second["canvas"]])

        self.headers["Cookie"] = first_cookie
        self.assertEqual(self.list_canvases(), [first["canvas"]])


class CanvasMigrationTests(unittest.TestCase):
    def test_adds_optional_fields_to_existing_canvases(self):
        with TemporaryDirectory() as directory:
            database_path = Path(directory) / "notes.sqlite3"
            legacy_schema = SCHEMA
            for column in ("workflow", "knowledge_map", "source", "source_id", "source_format", "source_segments"):
                legacy_schema = legacy_schema.replace(f"    {column} TEXT,\n", "")
            connection = sqlite3.connect(database_path)
            with connection:
                connection.executescript(legacy_schema)
                connection.execute("INSERT INTO users VALUES (1, 'student', 'student', X'00', X'00')")
                connection.execute(
                    "INSERT INTO canvases VALUES ('legacy', 1, '旧画布', ?, '旧分析', 'start', 'end', 5)",
                    (encode_mind_map({"label": "旧主题", "children": []}),),
                )
            connection.close()
            config = Config("127.0.0.1", 0, "", database_path, "", "", "test-model")
            for _ in range(2):
                with Service(config) as service, service.database() as db:
                    row = db.execute(
                        "SELECT id, title, mind_map, workflow, knowledge_map, analysis, source, "
                        "source_id AS sourceId, source_format AS sourceFormat, source_segments, revision FROM canvases",
                    ).fetchone()
                    canvas = canvas_payload(row, ())
                    self.assertEqual(canvas["mindMap"]["label"], "旧主题")
                    self.assertEqual(row["revision"], 5)
                    self.assertIsNone(canvas["workflow"])
                    self.assertIsNone(canvas["knowledgeMap"])
                    self.assertIsNone(canvas["source"])
                    self.assertIsNone(canvas["sourceId"])
                    self.assertIsNone(canvas["sourceFormat"])
                    self.assertIsNone(canvas["sourceSegments"])


if __name__ == "__main__":
    unittest.main()


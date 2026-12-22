"""An account whose quota is used up is skipped; the task moves on to the next account."""
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

QUOTA_TEXT = ("模型未生成媒体，仅返回文本: 这次没能生成成功：过去 24 小时的视频生成额度已经用完，"
              "系统暂时拒绝了新视频。")

with tempfile.TemporaryDirectory() as home:
    os.environ.update(MUSE2API_HOME=home, MUSE2API_PROFILE_ROOT=home,
                      MUSE2API_KEY="test-only")
    spec = importlib.util.spec_from_file_location("quota_rotation_candidate", ROOT / "app.py")
    app = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = app
    spec.loader.exec_module(app)

    ids = [app.store.add_account({"hatch_sess": n, "hatch_vml": n,
                                  "hatch_native_auth_device": n}, n)["id"]
           for n in ("one", "two", "three")]
    common = [
        patch.object(app, "_renew_and_persist", side_effect=lambda ident, **_: app.store.get_account(ident)),
        patch.object(app.engine, "start"), patch.object(app.engine, "reset_thread"),
        patch.object(app.engine, "close_current_page"),
    ]

    def run(side_effect, kind="video"):
        calls = []

        def generate(cookies, prompt, **kwargs):
            calls.append(cookies["hatch_sess"])
            return side_effect(cookies["hatch_sess"], len(calls))

        for p in common:
            p.start()
        try:
            with patch.object(app.engine, "generate", side_effect=generate):
                try:
                    return calls, app._run_generation_locked(
                        "p", kind, 60, deadline=app.time.monotonic() + 60)
                except Exception as exc:  # noqa: BLE001
                    return calls, exc
        finally:
            for p in reversed(common):
                p.stop()

    ok = {"filename": "ok.mp4", "size": 1, "kind": "video"}

    # 1. Two exhausted accounts, the third works: the task succeeds on the third.
    def two_exhausted(sess, n):
        if sess in ("one", "two"):
            raise app.MuseModelRefusalError(QUOTA_TEXT)
        return ok
    calls, result = run(two_exhausted)
    assert isinstance(result, tuple) and result[0] == ok, result
    assert sorted(calls) == ["one", "three", "two"], calls
    blocked = app._quota_blocked("video")
    assert blocked == {ids[0], ids[1]}, blocked
    assert app._quota_blocked("image") == set()
    print("PASS: exhausted accounts are skipped and the task succeeds on the next one")

    # 2. The cooled accounts are not tried again by the next task.
    calls, result = run(lambda sess, n: ok)
    assert calls == ["three"], calls
    print("PASS: a later task goes straight to an account with quota left")

    # 3. Everything exhausted: a clear quota error, each account tried once.
    with app._QUOTA_LOCK:
        app._quota_until.clear()
    calls, result = run(lambda sess, n: (_ for _ in ()).throw(app.MuseModelRefusalError(QUOTA_TEXT)))
    assert isinstance(result, app.MuseQuotaExhaustedError), result
    assert sorted(calls) == ["one", "three", "two"], calls
    calls, result = run(lambda sess, n: ok)
    assert calls == [] and isinstance(result, app.MuseQuotaExhaustedError), (calls, result)
    print("PASS: when every account is exhausted the task fails fast with a quota error")

    # 4. Image tasks are unaffected by video cooldowns.
    calls, result = run(lambda sess, n: ok, kind="image")
    assert len(calls) == 1 and isinstance(result, tuple), (calls, result)
    print("PASS: video cooldown does not block image tasks")

    # 5. An ordinary refusal is still terminal and does not cool the account.
    with app._QUOTA_LOCK:
        app._quota_until.clear()
    calls, result = run(lambda sess, n: (_ for _ in ()).throw(
        app.MuseModelRefusalError("模型未生成媒体，仅返回文本: 这个内容违反了使用政策")))
    assert len(calls) == 1 and isinstance(result, app.MuseModelRefusalError), (calls, result)
    assert not isinstance(result, app.MuseQuotaExhaustedError)
    assert app._quota_blocked("video") == set()
    print("PASS: a content refusal is still terminal and cools nothing")

    # 6. Restart: recent quota failures are remembered, old ones are not.
    now = app.time.time()
    tasks = [
        {"kind": "video", "account": ids[0], "status": "failed", "error": QUOTA_TEXT, "updated_at": now - 600},
        {"kind": "video", "account": ids[1], "status": "failed", "error": QUOTA_TEXT, "updated_at": now - 10 ** 6},
        {"kind": "video", "account": ids[2], "status": "failed", "error": "生成失败: x", "updated_at": now - 60},
    ]
    assert app._seed_quota_from_tasks(tasks, now=now) == 1
    assert app._quota_blocked("video") == {ids[0]}
    print("PASS: recent quota failures survive a restart")

"""Sync AntiLink mobile/ACP/CLI conversations into PC Desktop Antigravity (~/.gemini/antigravity).

Why this exists:
1. `agy acp --app-data-dir antigravity` writes conversations directly into `~/.gemini/antigravity/`,
   but tags them with `project_id = "default-cli-project"` and `source = 17` and updates
   `jetbox_summaries_proto.pb` instead of `agyhub_summaries_proto.pb`.
   PC Desktop `Antigravity.exe` hides `default-cli-project` in its sidebar.
2. Legacy `agy -p` conversations live in `~/.gemini/antigravity-cli/` with `default-cli-project`.
   This script can also migrate them into `~/.gemini/antigravity/` so both old and new mobile chats
   appear natively under the matching Desktop project (or `outside-of-project` -> Conversations).
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil
import sqlite3
import sys
import time
import urllib.parse
from pathlib import Path


def read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    v = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        v |= (b & 0x7F) << shift
        if not (b & 0x80):
            return v, pos
        shift += 7


def encode_varint(v: int) -> bytes:
    out = bytearray()
    while True:
        b = v & 0x7F
        v >>= 7
        if v:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def read_proto_string_field(buf: bytes, target_field: int, nested_fields: tuple[int, ...] = ()) -> str | None:
    i = 0
    n = len(buf)
    while i < n:
        tag, i = read_varint(buf, i)
        fnum = tag >> 3
        wt = tag & 7
        if wt == 0:
            _, i = read_varint(buf, i)
        elif wt == 1:
            i += 8
        elif wt == 5:
            i += 4
        elif wt == 2:
            ln, vs = read_varint(buf, i)
            val = buf[vs : vs + ln]
            i = vs + ln
            if nested_fields and fnum == nested_fields[0]:
                found = read_proto_string_field(val, target_field, nested_fields[1:])
                if found is not None:
                    return found
            elif not nested_fields and fnum == target_field:
                return val.decode("utf-8", errors="replace")
        else:
            break
    return None


def patch_proto_string_field(
    buf: bytes,
    target_field: int,
    new_str: str,
    nested_fields: tuple[int, ...] = (),
) -> tuple[bytes, bool]:
    i = 0
    n = len(buf)
    out = bytearray()
    changed = False
    while i < n:
        tag_start = i
        tag, i = read_varint(buf, i)
        fnum = tag >> 3
        wt = tag & 7
        if wt == 0:
            _, i = read_varint(buf, i)
            out.extend(buf[tag_start:i])
        elif wt == 1:
            i += 8
            out.extend(buf[tag_start:i])
        elif wt == 5:
            i += 4
            out.extend(buf[tag_start:i])
        elif wt == 2:
            ln, vs = read_varint(buf, i)
            val = buf[vs : vs + ln]
            i = vs + ln
            if nested_fields and fnum == nested_fields[0]:
                sub_val, sub_changed = patch_proto_string_field(val, target_field, new_str, nested_fields[1:])
                if sub_changed:
                    changed = True
                    out.extend(encode_varint(tag))
                    out.extend(encode_varint(len(sub_val)))
                    out.extend(sub_val)
                else:
                    out.extend(buf[tag_start:i])
            elif not nested_fields and fnum == target_field:
                changed = True
                nb = new_str.encode("utf-8")
                out.extend(encode_varint(tag))
                out.extend(encode_varint(len(nb)))
                out.extend(nb)
            else:
                out.extend(buf[tag_start:i])
        else:
            raise ValueError(f"Unsupported protobuf wire type {wt}")
    if not nested_fields and not changed:
        nb = new_str.encode("utf-8")
        out.extend(encode_varint((target_field << 3) | 2))
        out.extend(encode_varint(len(nb)))
        out.extend(nb)
        changed = True
    elif nested_fields and not changed:
        # Recursively construct missing nested wrapper message(s)
        sub_val, _ = patch_proto_string_field(b"", target_field, new_str, nested_fields[1:])
        out.extend(encode_varint((nested_fields[0] << 3) | 2))
        out.extend(encode_varint(len(sub_val)))
        out.extend(sub_val)
        changed = True
    return bytes(out), changed


def patch_proto_varint_field(
    buf: bytes,
    target_field: int,
    new_val: int,
    nested_fields: tuple[int, ...] = (),
) -> tuple[bytes, bool]:
    i = 0
    n = len(buf)
    out = bytearray()
    changed = False
    while i < n:
        tag_start = i
        tag, i = read_varint(buf, i)
        fnum = tag >> 3
        wt = tag & 7
        if wt == 0:
            _, i = read_varint(buf, i)
            if not nested_fields and fnum == target_field:
                changed = True
                out.extend(encode_varint(tag))
                out.extend(encode_varint(new_val))
            else:
                out.extend(buf[tag_start:i])
        elif wt == 1:
            i += 8
            out.extend(buf[tag_start:i])
        elif wt == 5:
            i += 4
            out.extend(buf[tag_start:i])
        elif wt == 2:
            ln, vs = read_varint(buf, i)
            val = buf[vs : vs + ln]
            i = vs + ln
            if nested_fields and fnum == nested_fields[0]:
                sub_val, sub_changed = patch_proto_varint_field(val, target_field, new_val, nested_fields[1:])
                if sub_changed:
                    changed = True
                    out.extend(encode_varint(tag))
                    out.extend(encode_varint(len(sub_val)))
                    out.extend(sub_val)
                else:
                    out.extend(buf[tag_start:i])
            else:
                out.extend(buf[tag_start:i])
        else:
            raise ValueError(f"Unsupported protobuf wire type {wt}")
    return bytes(out), changed


def strip_proto_field(buf: bytes, target_field: int) -> bytes:
    i = 0
    n = len(buf)
    out = bytearray()
    while i < n:
        tag_start = i
        tag, i = read_varint(buf, i)
        fnum = tag >> 3
        wt = tag & 7
        if wt == 0:
            _, i = read_varint(buf, i)
        elif wt == 1:
            i += 8
        elif wt == 5:
            i += 4
        elif wt == 2:
            ln, vs = read_varint(buf, i)
            i = vs + ln
        else:
            out.extend(buf[tag_start:])
            break
        if fnum != target_field:
            out.extend(buf[tag_start:i])
    return bytes(out)


def upsert_proto_map_entry(proto_bytes: bytes, key_str: str, val_bytes: bytes) -> bytes:
    i = 0
    n = len(proto_bytes)
    out = bytearray()
    while i < n:
        tag_start = i
        tag, i = read_varint(proto_bytes, i)
        fnum = tag >> 3
        wt = tag & 7
        if wt == 2:
            ln, vs = read_varint(proto_bytes, i)
            entry = proto_bytes[vs : vs + ln]
            i = vs + ln
            if fnum == 1:
                k = read_proto_string_field(entry, 1)
                if k == key_str:
                    continue
            out.extend(proto_bytes[tag_start:i])
        elif wt == 0:
            _, i = read_varint(proto_bytes, i)
            out.extend(proto_bytes[tag_start:i])
        elif wt == 1:
            i += 8
            out.extend(proto_bytes[tag_start:i])
        elif wt == 5:
            i += 4
            out.extend(proto_bytes[tag_start:i])
        else:
            break
    kb = key_str.encode("utf-8")
    inner = bytearray()
    inner.extend(encode_varint((1 << 3) | 2))
    inner.extend(encode_varint(len(kb)))
    inner.extend(kb)
    inner.extend(encode_varint((2 << 3) | 2))
    inner.extend(encode_varint(len(val_bytes)))
    inner.extend(val_bytes)
    out.extend(encode_varint((1 << 3) | 2))
    out.extend(encode_varint(len(inner)))
    out.extend(inner)
    return bytes(out)


def remove_proto_map_entry(proto_bytes: bytes, key_str: str) -> bytes:
    i = 0
    n = len(proto_bytes)
    out = bytearray()
    while i < n:
        tag_start = i
        tag, i = read_varint(proto_bytes, i)
        fnum = tag >> 3
        wt = tag & 7
        if wt == 2:
            ln, vs = read_varint(proto_bytes, i)
            entry = proto_bytes[vs : vs + ln]
            i = vs + ln
            if fnum == 1:
                k = read_proto_string_field(entry, 1)
                if k == key_str:
                    continue
            out.extend(proto_bytes[tag_start:i])
        elif wt == 0:
            _, i = read_varint(proto_bytes, i)
            out.extend(proto_bytes[tag_start:i])
        elif wt == 1:
            i += 8
            out.extend(proto_bytes[tag_start:i])
        elif wt == 5:
            i += 4
            out.extend(proto_bytes[tag_start:i])
        else:
            break
    return bytes(out)


def normalize_win_path(p: str) -> str:
    if not p:
        return ""
    s = p.strip()
    if s.lower().startswith("file://"):
        s = urllib.parse.unquote(re.sub(r"^file:///+", "", s, flags=re.IGNORECASE))
    s = s.replace("\\", "/").rstrip("/")
    return s.lower()


def resolve_project_id(gemini_root: Path, workspace_path: str, explicit_project_id: str = "") -> str:
    if explicit_project_id and explicit_project_id != "default-cli-project":
        return explicit_project_id

    norm_ws = normalize_win_path(workspace_path)
    if not norm_ws:
        return "outside-of-project"

    proj_dir = gemini_root / "config" / "projects"
    if proj_dir.is_dir():
        for pf in sorted(proj_dir.glob("*.json")):
            try:
                data = json.loads(pf.read_text(encoding="utf-8"))
            except Exception:
                continue
            pid = str(data.get("id") or "").strip()
            if not pid or pid in ("default-cli-project", "outside-of-project"):
                continue
            if data.get("sidecar"):
                continue
            resources = (data.get("projectResources") or {}).get("resources") or []
            for res in resources:
                if not isinstance(res, dict):
                    continue
                uri = res.get("folderUri") or (res.get("gitFolder") or {}).get("folderUri") or ""
                if uri and normalize_win_path(uri) == norm_ws:
                    return pid

    return "outside-of-project"


def ensure_annotation_file(desktop_root: Path, cid: str, title: str) -> None:
    if not title:
        return
    ann_dir = desktop_root / "annotations"
    ann_dir.mkdir(parents=True, exist_ok=True)
    ann_path = ann_dir / f"{cid}.pbtxt"
    escaped = title.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ").replace("\r", " ").strip()
    if not escaped:
        return
    if ann_path.exists():
        content = ann_path.read_text(encoding="utf-8", errors="replace")
        if re.search(r'title\s*:\s*"[^"]+"', content):
            return
        if "title:" in content:
            content = re.sub(r'title\s*:\s*"[^"]*"', f'title:"{escaped}"', content, count=1)
        else:
            content = f'title:"{escaped}" ' + content
        ann_path.write_text(content, encoding="utf-8")
    else:
        ann_path.write_text(f'title:"{escaped}"\n', encoding="utf-8")


def copy_with_retry(src: Path, dst: Path, retries: int = 8) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    last_err: Exception | None = None
    for i in range(retries):
        try:
            shutil.copy2(src, dst)
            return
        except OSError as exc:
            last_err = exc
            time.sleep(0.08 * (i + 1))
    if last_err:
        raise last_err


def sync_conversation(
    gemini_root: Path,
    cid: str,
    workspace_path: str = "",
    title_hint: str = "",
    explicit_project_id: str = "",
    migrate_from_cli: bool = False,
) -> dict:
    desktop_root = gemini_root / "antigravity"
    cli_root = gemini_root / "antigravity-cli"
    desk_db = desktop_root / "conversations" / f"{cid}.db"
    cli_db = cli_root / "conversations" / f"{cid}.db"

    migrated = False
    if migrate_from_cli and cli_db.exists():
        # Copy DB (+ wal/shm if present) and brain directory into Desktop store
        for ext in ("", "-wal", "-shm"):
            src_f = cli_root / "conversations" / f"{cid}.db{ext}"
            dst_f = desktop_root / "conversations" / f"{cid}.db{ext}"
            if src_f.exists():
                copy_with_retry(src_f, dst_f)
            elif ext in ("-wal", "-shm") and dst_f.exists():
                try:
                    dst_f.unlink()
                except OSError:
                    pass

        src_brain = cli_root / "brain" / cid
        dst_brain = desktop_root / "brain" / cid
        if src_brain.is_dir():
            shutil.copytree(src_brain, dst_brain, dirs_exist_ok=True)

        src_ann = cli_root / "annotations" / f"{cid}.pbtxt"
        dst_ann = desktop_root / "annotations" / f"{cid}.pbtxt"
        if src_ann.exists() and not dst_ann.exists():
            copy_with_retry(src_ann, dst_ann)
        migrated = True

    if not desk_db.exists():
        return {"ok": False, "reason": f"Desktop conversation DB not found: {desk_db}"}

    # 1. Inspect & patch conversations/<cid>.db
    con = sqlite3.connect(str(desk_db), timeout=8)
    try:
        row = con.execute("SELECT data FROM trajectory_metadata_blob LIMIT 1").fetchone()
        existing_blob = bytes(row[0]) if row and row[0] else b""
        existing_proj = read_proto_string_field(existing_blob, 18) if existing_blob else ""
        if explicit_project_id:
            target_proj = explicit_project_id
        elif existing_proj and existing_proj != "default-cli-project":
            target_proj = existing_proj
        else:
            target_proj = resolve_project_id(gemini_root, workspace_path)

        if existing_blob:
            patched_blob = existing_blob
            blob_changed = False
            if existing_proj != target_proj:
                patched_blob, ch = patch_proto_string_field(patched_blob, 18, target_proj)
                blob_changed = blob_changed or ch
            patched_blob, ch2 = patch_proto_varint_field(patched_blob, 25, 1)
            blob_changed = blob_changed or ch2
            if blob_changed:
                con.execute("UPDATE trajectory_metadata_blob SET data = ?", (patched_blob,))
        con.execute("UPDATE trajectory_meta SET source = 1 WHERE source != 1")
        con.commit()
    finally:
        con.close()

    # 2. Read CLI summary row if needed (for title / raw_summary when migrating)
    cli_summary_row = None
    cli_sum_db = cli_root / "conversation_summaries.db"
    if cli_sum_db.exists():
        try:
            ccon = sqlite3.connect(f"file:{cli_sum_db}?mode=ro", uri=True, timeout=5)
            ccon.row_factory = sqlite3.Row
            r = ccon.execute("SELECT * FROM conversation_summaries WHERE conversation_id = ?", (cid,)).fetchone()
            if r:
                cli_summary_row = dict(r)
            ccon.close()
        except Exception:
            pass

    # 3. Patch desktop conversation_summaries.db
    desk_sum_db = desktop_root / "conversation_summaries.db"
    patched_raw_summary: bytes | None = None
    effective_title = title_hint.strip()

    if desk_sum_db.exists():
        scon = sqlite3.connect(str(desk_sum_db), timeout=8)
        scon.row_factory = sqlite3.Row
        try:
            drow = scon.execute("SELECT * FROM conversation_summaries WHERE conversation_id = ?", (cid,)).fetchone()
            base_row = dict(drow) if drow else (dict(cli_summary_row) if cli_summary_row else None)
            if base_row:
                cur_title = str(base_row.get("title") or "").strip()
                cli_title = str((cli_summary_row or {}).get("title") or "").strip()
                effective_title = cur_title or cli_title or effective_title or f"会话 {cid[:8]}"

                raw_sum = base_row.get("raw_summary") or (cli_summary_row or {}).get("raw_summary")
                if raw_sum:
                    raw_bytes = bytes(raw_sum)
                    # Strip f20 (CLI source=17 marker) so Antigravity.exe Desktop sidebar does NOT hide it!
                    patched_raw_summary = strip_proto_field(raw_bytes, 20)
                    patched_raw_summary, _ = patch_proto_string_field(
                        patched_raw_summary, 18, target_proj, nested_fields=(17,)
                    )
                    patched_raw_summary, _ = patch_proto_varint_field(
                        patched_raw_summary, 25, 1, nested_fields=(17,)
                    )
                    # Ensure annotations title (f15 -> f1) is populated so Desktop sidebar displays the real title
                    cur_proto_title = read_proto_string_field(patched_raw_summary, 1, nested_fields=(15,))
                    if effective_title and not (cur_proto_title or "").strip():
                        patched_raw_summary, _ = patch_proto_string_field(
                            patched_raw_summary, 1, effective_title, nested_fields=(15,)
                        )

                if drow:
                    scon.execute(
                        """UPDATE conversation_summaries
                           SET project_id = ?,
                               title = CASE WHEN title = '' THEN ? ELSE title END,
                               app_data_dir = 'antigravity',
                               raw_summary = COALESCE(?, raw_summary)
                           WHERE conversation_id = ?""",
                        (target_proj, effective_title, patched_raw_summary, cid),
                    )
                else:
                    cols = list(base_row.keys())
                    base_row["project_id"] = target_proj
                    base_row["title"] = effective_title
                    base_row["app_data_dir"] = "antigravity"
                    if patched_raw_summary is not None:
                        base_row["raw_summary"] = patched_raw_summary
                    placeholders = ",".join("?" for _ in cols)
                    scon.execute(
                        f"INSERT OR REPLACE INTO conversation_summaries ({','.join(cols)}) VALUES ({placeholders})",
                        [base_row[c] for c in cols],
                    )
                scon.commit()
        finally:
            scon.close()

    # 4. Ensure annotation pbtxt exists
    ensure_annotation_file(desktop_root, cid, effective_title)

    # 5. Upsert into agyhub_summaries_proto.pb
    pb_path = desktop_root / "agyhub_summaries_proto.pb"
    if patched_raw_summary and pb_path.exists():
        try:
            pb_raw = pb_path.read_bytes()
            new_pb = upsert_proto_map_entry(pb_raw, cid, patched_raw_summary)
            tmp = pb_path.with_suffix(".pb.tmp")
            tmp.write_bytes(new_pb)
            os.replace(tmp, pb_path)
        except OSError:
            pass

    return {
        "ok": True,
        "conversationId": cid,
        "projectId": target_proj,
        "title": effective_title,
        "migrated": migrated,
    }


def resync_all_proto(gemini_root: Path, limit: int = 120) -> dict:
    """Reconcile all desktop conversation_summaries rows (non-subagent, non-default-cli-project) into agyhub_summaries_proto.pb."""
    desktop_root = gemini_root / "antigravity"
    desk_sum_db = desktop_root / "conversation_summaries.db"
    pb_path = desktop_root / "agyhub_summaries_proto.pb"
    if not desk_sum_db.exists() or not pb_path.exists():
        return {"ok": False, "reason": "Missing summary DB or proto file"}

    scon = sqlite3.connect(f"file:{desk_sum_db}?mode=ro", uri=True, timeout=5)
    rows = scon.execute(
        """SELECT conversation_id, raw_summary, project_id, title
           FROM conversation_summaries
           WHERE parent_conversation_id = ''
             AND project_id != ''
             AND project_id != 'default-cli-project'
             AND raw_summary IS NOT NULL
           ORDER BY last_modified_time DESC
           LIMIT ?""",
        (limit,),
    ).fetchall()
    scon.close()

    pb_bytes = pb_path.read_bytes()
    # Prune deleted ghost entries whose .db file no longer exists in either antigravity or antigravity-cli
    cli_root = gemini_root / "antigravity-cli"
    i = 0
    n = len(pb_bytes)
    cleaned_pb = bytearray()
    while i < n:
        tag_start = i
        tag, i = read_varint(pb_bytes, i)
        fnum = tag >> 3
        wt = tag & 7
        if wt == 2:
            ln, vs = read_varint(pb_bytes, i)
            entry = pb_bytes[vs : vs + ln]
            i = vs + ln
            if fnum == 1:
                k = read_proto_string_field(entry, 1)
                if k and not (desktop_root / "conversations" / f"{k}.db").exists() and not (cli_root / "conversations" / f"{k}.db").exists():
                    continue
            cleaned_pb.extend(pb_bytes[tag_start:i])
        elif wt == 0:
            _, i = read_varint(pb_bytes, i)
            cleaned_pb.extend(pb_bytes[tag_start:i])
        elif wt == 1:
            i += 8
            cleaned_pb.extend(pb_bytes[tag_start:i])
        elif wt == 5:
            i += 4
            cleaned_pb.extend(pb_bytes[tag_start:i])
        else:
            cleaned_pb.extend(pb_bytes[tag_start:])
            break
    pb_bytes = bytes(cleaned_pb)

    count = 0
    for cid, raw_sum, proj_id, title in rows:
        if not (desktop_root / "conversations" / f"{cid}.db").exists():
            continue
        pb_bytes = upsert_proto_map_entry(pb_bytes, cid, bytes(raw_sum))
        if title:
            ensure_annotation_file(desktop_root, cid, title)
        count += 1

    tmp = pb_path.with_suffix(".pb.tmp")
    tmp.write_bytes(pb_bytes)
    os.replace(tmp, pb_path)
    return {"ok": True, "syncedCount": count}


def delete_conversation_files(gemini_root: Path, cid: str) -> dict:
    """Remove a disposable test conversation cleanly from both desktop and cli stores."""
    removed = []
    for root_name in ("antigravity", "antigravity-cli"):
        root = gemini_root / root_name
        for ext in ("", "-wal", "-shm"):
            p = root / "conversations" / f"{cid}.db{ext}"
            if p.exists():
                p.unlink(missing_ok=True)
                removed.append(str(p))
        b = root / "brain" / cid
        if b.exists():
            shutil.rmtree(b, ignore_errors=True)
            removed.append(str(b))
        ann = root / "annotations" / f"{cid}.pbtxt"
        if ann.exists():
            ann.unlink(missing_ok=True)
            removed.append(str(ann))
        sdb = root / "conversation_summaries.db"
        if sdb.exists():
            try:
                con = sqlite3.connect(str(sdb), timeout=5)
                con.execute("DELETE FROM conversation_summaries WHERE conversation_id = ?", (cid,))
                con.execute("DELETE FROM conversations_fts WHERE conversation_id = ?", (cid,))
                con.commit()
                con.close()
            except Exception:
                pass
        for pb_name in ("agyhub_summaries_proto.pb", "jetbox_summaries_proto.pb"):
            pbp = root / pb_name
            if pbp.exists():
                try:
                    raw = pbp.read_bytes()
                    new_raw = remove_proto_map_entry(raw, cid)
                    if len(new_raw) != len(raw):
                        tmp = pbp.with_suffix(".pb.tmp")
                        tmp.write_bytes(new_raw)
                        os.replace(tmp, pbp)
                except Exception:
                    pass
    return {"ok": True, "conversationId": cid, "removed": removed}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--gemini-root", default=os.path.expanduser(r"~\.gemini"))
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sync = sub.add_parser("sync")
    p_sync.add_argument("--id", required=True)
    p_sync.add_argument("--workspace", default="")
    p_sync.add_argument("--title", default="")
    p_sync.add_argument("--project-id", default="")
    p_sync.add_argument("--migrate-from-cli", action="store_true")

    p_resync = sub.add_parser("resync-all")
    p_resync.add_argument("--limit", type=int, default=120)

    p_del = sub.add_parser("delete")
    p_del.add_argument("--id", required=True)

    sub.add_parser("check-running")

    args = parser.parse_args()
    groot = Path(args.gemini_root)

    if args.cmd == "sync":
        res = sync_conversation(
            groot,
            args.id,
            workspace_path=args.workspace,
            title_hint=args.title,
            explicit_project_id=args.project_id,
            migrate_from_cli=args.migrate_from_cli,
        )
    elif args.cmd == "resync-all":
        res = resync_all_proto(groot, args.limit)
    elif args.cmd == "delete":
        res = delete_conversation_files(groot, args.id)
    elif args.cmd == "check-running":
        sdb = groot / "antigravity" / "conversation_summaries.db"
        running = 0
        if sdb.exists():
            try:
                con = sqlite3.connect(f"file:{sdb}?mode=ro", uri=True, timeout=3)
                running = con.execute(
                    "SELECT COUNT(*) FROM conversation_summaries WHERE status LIKE '%RUNNING%' AND project_id != 'default-cli-project'"
                ).fetchone()[0]
                con.close()
            except Exception:
                running = 0
        res = {"ok": True, "running": int(running)}
    else:
        res = {"ok": False, "reason": "unknown command"}

    print(json.dumps(res, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())

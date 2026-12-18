# -*- coding: utf-8 -*-
"""
刷题站数据构建：从 考研/ 笔记抽取 408 与数学错题 → site/quiz/data.json

数据源（只读，不改源文件）：
  408  408/<科目>/客观题知识漏洞.md  ×4  （题型精练错题：原题 + 选项 + 答案 + 解析）
       408/真题错题.md                  （2017 真题错题）
  数学 数学/高数/题目.md               （85 题，含少量选择题）
       数学/线性代数/题目.md           （23 题）
       数学/高数/大题.md               （3 题解答/证明题）

用法：python quiz/build_quiz_data.py [--check]
  在 site 根目录或 quiz 目录运行均可；输出 quiz/data.json。
"""
import json
import re
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
SITE = HERE.parent
KAOYAN = SITE.parent / "考研"
OUT = HERE / "data.json"

# ---------------------------------------------------------------- 通用工具
IMG_MD_RE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)([^)]*)\)")


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def rewrite_images(text: str, prefix: str) -> str:
    """把笔记里的相对图片路径 rebase 到站点根（quiz 页面在 /quiz/ 下，用 ../ 前缀）。"""
    if not text:
        return text

    def repl(m):
        alt, src, tail = m.group(1), m.group(2), m.group(3)
        if re.match(r"^(https?:|data:|/|\.\./)", src):
            return m.group(0)
        return f"![{alt}](../{prefix}{src}{tail})"

    return IMG_MD_RE.sub(repl, text)


# ---------------------------------------------------------------- 408 解析
ENTRY_RE = re.compile(r"^\*\*([①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]+)\s*(.+?)\*\*\s*$")
Q_RE = re.compile(r"^\*\*原题\s*(\d+)\*\*[：:]\s*(.*)$")
FREE_Q_RE = re.compile(r"^\*\*原题（综合应用题\s*(\d+)）\*\*[：:]\s*(.*)$")
OPT_RE = re.compile(r"^([A-D])[.．、]\s*")
ANS_LINE_RE = re.compile(
    r"^\*\*(?:原题|第)\s*(\d+)\s*题?\*\*[\s\u3000]*答案[：:]\s*\*\*(.+?)\*\*"
)
SHORT_ANS_RE = re.compile(r"^\*\*答（一句话版）\*\*[：:]\s*(.+)$")
def parse_key(raw: str):
    """从答案原文提取选项字母。返回 (mode, key)：
    唯一字母 → single；多个字母（如「A（海明码）、C（CRC 码）」/「C、A、C、A」）→ multi。"""
    letters = re.findall(r"(?:^|[、,，/／])\s*[（(]?([A-D])(?=$|[、,，\s（(）)。.．;；])", raw)
    uniq = []
    for ch in letters:
        if ch not in uniq:
            uniq.append(ch)
    if len(uniq) == 1:
        return "single", uniq[0]
    if uniq:
        # 多空 / 组合选择题（如「C、A、C、A」「A（海明码）、C（CRC 码）」）不自动判分
        return "none", ""
    return "none", ""


def parse_quote_block(bl, img_prefix: str):
    """解析一个引用块：`> **原题 N**：题干` + 选项/图片/续行。"""
    lines = [re.sub(r"^>\s?", "", x, count=1).rstrip() for x in bl]
    head_i = next((k for k, l in enumerate(lines) if l.strip()), None)
    if head_i is None:
        return None
    head = lines[head_i].strip()
    mf = FREE_Q_RE.match(head)
    if mf:
        q = {"type": "freeform", "num": int(mf.group(1)), "stem": mf.group(2).strip(),
             "options": {}, "raw_answer": "", "answer": "", "key": "", "mode": "free"}
        rest = lines[head_i + 1:]
    else:
        mq = Q_RE.match(head)
        if not mq:
            return None
        q = {"type": "choice", "num": int(mq.group(1)), "stem": mq.group(2).strip(),
             "options": {}, "raw_answer": "", "answer": "", "key": "", "mode": ""}
        rest = lines[head_i + 1:]

    mode = "stem"
    last_opt = None
    pending_blank = False
    stem_paras = [q["stem"]] if q["stem"] else []

    def add_stem(txt):
        nonlocal pending_blank
        txt = txt.strip()
        if not txt:
            return
        if not stem_paras or pending_blank:
            stem_paras.append(txt)
        else:
            stem_paras[-1] += txt
        pending_blank = False

    for raw in rest:
        s = raw.strip()
        if not s:
            pending_blank = True
            continue
        mo = OPT_RE.match(s)
        if mo:
            mode = "opt"
            letter = mo.group(1)
            rest_txt = s[mo.end():]
            # 顺序切分同行的多个选项：只按「下一个应出现的字母」切，
            # 这样 D. A、B、C 都可以 这类含字母的选项文本不会被误拆。
            while True:
                nxt = chr(ord(letter) + 1) if letter < "D" else None
                mm = re.search(r"[\s\u3000]+" + nxt + r"[.．、]", rest_txt) if nxt else None
                if not mm:
                    q["options"][letter] = rest_txt.strip()
                    last_opt = letter
                    break
                q["options"][letter] = rest_txt[:mm.start()].strip()
                last_opt = letter
                rest_txt = rest_txt[mm.end():]
                letter = nxt
            pending_blank = False
            continue
        if IMG_MD_RE.search(s):
            s = rewrite_images(s, img_prefix)
        if mode == "opt" and last_opt:
            q["options"][last_opt] = (q["options"][last_opt] + " " + s).strip()
        else:
            if pending_blank and mode == "opt":
                mode = "stem"
            add_stem(s)

    q["stem"] = "\n\n".join(p for p in stem_paras if p)
    return q


def parse_entries(body_lines, img_prefix: str):
    """把一个小节的正文切成条目（`**① …**`），每条含 questions + details 解析文本。"""
    entries = []
    cur = None
    i = 0
    while i < len(body_lines):
        line = body_lines[i]
        s = line.strip()
        if not s:
            i += 1
            continue
        if s.startswith("<details"):
            j = i
            dl = []
            while j < len(body_lines):
                dl.append(body_lines[j])
                if "</details>" in body_lines[j]:
                    break
                j += 1
            inner = "\n".join(dl)
            inner = re.sub(r"^<details[^>]*>\s*", "", inner)
            inner = re.sub(r"<summary>.*?</summary>\s*", "", inner, flags=re.S)
            inner = inner.replace("</details>", "").strip()
            if cur is not None:
                cur["details"] = ((cur["details"] + "\n\n" + inner).strip()
                                  if cur["details"] else inner)
            i = j + 1
            continue
        if s.startswith(">"):
            j = i
            bl = []
            while j < len(body_lines) and body_lines[j].lstrip().startswith(">"):
                bl.append(body_lines[j].strip())
                j += 1
            q = parse_quote_block(bl, img_prefix)
            if q is not None and cur is not None:
                cur["questions"].append(q)
            i = j
            continue
        me = ENTRY_RE.match(s)
        if me:
            cur = {"marker": me.group(1), "title": me.group(2).strip(),
                   "questions": [], "details": ""}
            entries.append(cur)
            i += 1
            continue
        i += 1
    return entries


def finalize_entries(entries):
    """按题号把 details 里的答案行绑定到各个原题，并输出扁平题目列表。"""
    out = []
    for e in entries:
        details = e["details"]
        ans_map = defaultdict(list)
        short_answer = ""
        for ln in details.splitlines():
            s = ln.strip()
            m = ANS_LINE_RE.match(s)
            if m:
                ans_map[int(m.group(1))].append(m.group(2).strip())
                continue
            ms = SHORT_ANS_RE.match(s)
            if ms:
                short_answer = ms.group(1).strip()
        for q in e["questions"]:
            if q["type"] == "choice":
                bucket = ans_map.get(q["num"]) or []
                if not bucket:
                    continue          # 无答案的引用题（如「题干见本节 ①」）不入库
                raw = bucket.pop(0)
                q["raw_answer"] = raw
                q["answer"] = raw
                mode, key = parse_key(raw)
                q["mode"] = mode
                q["key"] = key
            else:
                q["answer"] = short_answer
                q["raw_answer"] = short_answer
            q["analysis"] = details
            q["topic"] = e["title"]
            q["entry_marker"] = e["marker"]
            out.append(q)
    return out


def parse_408_lib():
    subjects = []
    files = [
        ("os", "操作系统", "💿", "408/操作系统/客观题知识漏洞.md"),
        ("ds", "数据结构", "🌲", "408/数据结构/客观题知识漏洞.md"),
        ("co", "计算机组成原理", "⚙️", "408/计算机组成原理/客观题知识漏洞.md"),
        ("net", "计算机网络", "🌐", "408/计算机网络/客观题知识漏洞.md"),
    ]
    for sid, name, icon, rel in files:
        path = KAOYAN / rel
        text = read(path)
        img_prefix = str(Path(rel).parent.as_posix()) + "/"
        chunks = re.split(r"^###\s+", text, flags=re.M)
        sections = []
        for ch in chunks[1:]:
            lines = ch.splitlines()
            title = lines[0].strip()
            if not title or title.startswith("待整理"):
                continue
            entries = parse_entries(lines[1:], img_prefix)
            qs = finalize_entries(entries)
            if not qs:
                continue
            sec_idx = len(sections)
            for qi, q in enumerate(qs):
                q["id"] = f"{sid}-{sec_idx}-{qi}"
                q["num"] = q["num"]
            sections.append({"id": f"{sid}-{sec_idx}", "title": title, "questions": qs})
        subjects.append({
            "id": sid, "lib": "408", "name": name, "icon": icon,
            "source": rel,
            "desc": "《题型精练》基础巩固篇 · 客观题知识漏洞",
            "sections": sections,
        })

    # 真题错题（按年份 → 科目分节）
    zt_rel = "408/真题错题.md"
    zt_text = read(KAOYAN / zt_rel)
    zt_sections = []
    for ym in re.finditer(r"^##\s+(\d{4})\s*年\s*$", zt_text, flags=re.M):
        year = ym.group(1)
        start = ym.end()
        nxt = re.search(r"^##\s+", zt_text[start:], flags=re.M)
        chunk = zt_text[start:start + nxt.start()] if nxt else zt_text[start:]
        for cm in re.split(r"^###\s+", chunk, flags=re.M)[1:]:
            lines = cm.splitlines()
            title = lines[0].strip()
            if title.startswith("待整理") or "错题速记" in title:
                continue
            entries = parse_entries(lines[1:], "408/")
            qs = finalize_entries(entries)
            if not qs:
                continue
            for q in qs:
                # 从条目标题里提取「错选 D」「知识盲区」等标注
                tags = re.findall(r"错选\s*[A-D]|知识盲区|盲区|易错", q["topic"])
                q["tags"] = tags
            sec_idx = len(zt_sections)
            for qi, q in enumerate(qs):
                q["id"] = f"zt-{sec_idx}-{qi}"
            zt_sections.append({"id": f"zt-{sec_idx}", "title": f"{year} 真题 · {title}", "questions": qs})
    if zt_sections:
        subjects.append({
            "id": "zt", "lib": "408", "name": "408 真题错题", "icon": "🎯",
            "source": zt_rel,
            "desc": "408 历年真题错题（按年份整理）",
            "sections": zt_sections,
        })
    return subjects


# ---------------------------------------------------------------- 数学解析
MATH_MARK_RE = re.compile(r"^\*\*【([^】]+)】\*\*[ \t]*", re.M)
MATH_OPT_START_RE = re.compile(r"(?:^|\n)[ \t]*[（(]A[）)][ \t]*")


def split_math_options(stem: str):
    """从数学题干中拆出 (A)(B)(C)(D) 选项；不是选择题则原样返回。"""
    m = MATH_OPT_START_RE.search(stem)
    if not m:
        return stem, {}
    before = stem[:m.start()].strip()
    zone = stem[m.start():].strip()
    parts = re.split(r"[（(]([A-D])[）)]", zone)
    opts = {}
    if len(parts) >= 9:
        for k in range(1, len(parts) - 1, 2):
            letter = parts[k]
            txt = parts[k + 1].strip()
            # 去掉选项之间的空行/多余换行
            txt = re.sub(r"\s*\n\s*", " ", txt).strip()
            if letter in "ABCD":
                opts[letter] = txt
    if all(k in opts and opts[k] for k in "ABCD"):
        return before, opts
    return stem, {}


def parse_math_file(rel: str, sid: str, name: str, icon: str, desc: str):
    path = KAOYAN / rel
    text = read(path)
    img_prefix = str(Path(rel).parent.as_posix()) + "/"
    sections = []
    chunks = re.split(r"^###\s+", text, flags=re.M)
    for ch in chunks[1:]:
        clines = ch.splitlines()
        raw_title = clines[0].strip()
        if "#### 题 " not in ch:
            continue
        title = re.sub(r"（题[^）]*）\s*$", "", raw_title).strip()
        qparts = re.split(r"^#### 题\s+", ch, flags=re.M)[1:]
        qs = []
        for qp in qparts:
            qlines = qp.splitlines()
            mh = re.match(r"(\d+)[\u3000\s]+(.*)$", qlines[0].strip())
            if not mh:
                continue
            num = int(mh.group(1))
            qtitle = mh.group(2).strip()
            body = "\n".join(qlines[1:]).strip()
            body = re.sub(r"\n-{3,}\s*$", "", body).strip()
            mi = body.find("**【题目】**")
            if mi < 0:
                continue
            after_marker = body[mi + len("**【题目】**"):]
            mm = re.search(r"^\*\*【[^】]+】\*\*", after_marker.lstrip("\n"), flags=re.M)
            # 需要以行首定位：用 lstrip 后匹配，还原偏移
            rest0 = after_marker
            lead = len(rest0) - len(rest0.lstrip("\n"))
            rest_start = rest0[lead:]
            mm = MATH_MARK_RE.search(rest_start)
            if mm:
                stem_raw = rest_start[:mm.start()].strip()
                analysis = rest_start[mm.start():].strip()
            else:
                stem_raw = rest_start.strip()
                analysis = ""
            stem_raw = rewrite_images(stem_raw, img_prefix)
            analysis = rewrite_images(analysis, img_prefix)
            stem, opts = split_math_options(stem_raw)
            q = {
                "num": num,
                "title": qtitle,
                "stem": stem.strip(),
                "type": "choice" if opts else "solution",
                "options": opts,
                "answer": "",
                "key": "",
                "mode": "single" if opts else "free",
                "analysis": analysis,
                "topic": qtitle,
            }
            if opts:
                # 答案字母取解析里第一处「选 **(X)**」或「选 (X)」
                mm2 = re.search(r"选\s*\*{0,2}\s*[（(]([A-D])[）)]", analysis)
                if not mm2:
                    mm2 = re.search(r"选项\s*\*{0,2}\s*[（(]([A-D])[）)]", analysis)
                if mm2:
                    q["key"] = mm2.group(1)
                    q["answer"] = q["key"]
                else:
                    q["type"] = "solution"
                    q["mode"] = "free"
                    q["options"] = {}
            qs.append(q)
        if not qs:
            continue
        sec_idx = len(sections)
        for qi, q in enumerate(qs):
            q["id"] = f"{sid}-{sec_idx}-{qi}"
        sections.append({"id": f"{sid}-{sec_idx}", "title": title, "questions": qs})
    return {
        "id": sid, "lib": "math", "name": name, "icon": icon,
        "source": rel, "desc": desc, "sections": sections,
    }


def parse_math_lib():
    return [
        parse_math_file("数学/高数/题目.md", "gs", "高等数学", "📐",
                        "题目精练 · 按章节整理（选择/填空/解答）"),
        parse_math_file("数学/线性代数/题目.md", "la", "线性代数", "🧮",
                        "题目精练 · 按教材八章整理"),
        parse_math_file("数学/高数/大题.md", "gsbig", "高数 · 大题", "✍️",
                        "解答题与证明题（大题精练）"),
    ]


# ---------------------------------------------------------------- 汇总
def build():
    import build_exam_data  # 同目录：数学一 / 英语一 / 408 / 政治 真题
    subjects = parse_408_lib() + parse_math_lib() + build_exam_data.build_exams()
    total = 0
    for s in subjects:
        for sec in s["sections"]:
            total += len(sec["questions"])
    data = {
        "generated": datetime.now().isoformat(timespec="seconds"),
        "subjects": subjects,
        "total": total,
    }
    return data


def summarize(data):
    print(f"共 {data['total']} 题")
    for s in data["subjects"]:
        n = sum(len(sec["questions"]) for sec in s["sections"])
        nch = sum(1 for sec in s["sections"] for q in sec["questions"] if q["type"] == "choice")
        print(f"  [{s['lib']}] {s['name']}: {len(s['sections'])} 节 / {n} 题"
              f"（选择 {nch}，解答/综合 {n - nch}）")
        for sec in s["sections"]:
            print(f"      - {sec['title']}: {len(sec['questions'])} 题")


EXPECT = {
    "os": 119, "ds": 48, "co": 142, "net": 80, "zt": 10,
    "gs": 85, "la": 23, "gsbig": 3,
    # 真题
    "m1": 895, "en1": 1240, "cs408": 846, "zz": 908,
}


def main():
    data = build()
    summarize(data)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"已写入 {OUT} ({OUT.stat().st_size} bytes)")
    if "--check" in sys.argv:
        by = {s["id"]: sum(len(sec["questions"]) for sec in s["sections"]) for s in data["subjects"]}
        bad = {k: (by.get(k, 0), v) for k, v in EXPECT.items() if by.get(k, 0) != v}
        if bad:
            print("计数与预期不符:", bad)
            sys.exit(1)
        print("计数校验通过:", by)


if __name__ == "__main__":
    main()

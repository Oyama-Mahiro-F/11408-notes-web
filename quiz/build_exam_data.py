# -*- coding: utf-8 -*-
"""
真题数据构建：从本地数据源抽取 数学一 / 英语一 / 408 / 政治 真题 → 供 build_quiz_data.py 合并进 quiz/data.json

数据源（只读）：
  数学一  D:/university_learning/考研/keshuo-offline.html 内嵌 window.__KESHUO_MATH__
          （PondFish-me/fish.888.moe 题库 1987–2026，数一 40 套；图片缺的 3 题用
           试卷/Kaoyan-Math1-Papers 的图补到 quiz/assets/math1/）
  英语一  keshuo-offline.html 内嵌 window.__KESHUO_CORPUS__
          （1998–2026 英语一 29 套：完形 / 阅读 / 新题型，含译文、选项翻译、答案解析）
  408     试卷/anki/CS408-Past-Exams-Full-Guide-20261109.apkg（Anki 包，2009–2026 共 846 题）
          图为 quiz/assets/cs408/*.webp（由包内 SVG/PNG 栅格化 / 压缩）
  政治    试卷/anki/Politics-Past-Exams-2003-2026-20261203.apkg（Anki 包，2003–2026 共 908 题）
          图为 quiz/assets/politics/*.webp

依赖：beautifulsoup4、markdownify（本机已装）。
"""
import html
import json
import os
import re
import sqlite3
import tempfile
import zipfile
from collections import defaultdict
from pathlib import Path

from bs4 import BeautifulSoup, Comment
from markdownify import markdownify as _mdw

HERE = Path(__file__).resolve().parent
SITE = HERE.parent
KAOYAN = SITE.parent / "考研"


# ---------------------------------------------------------------- HTML → markdown
def _clean_md(s: str) -> str:
    s = re.sub(r"\n{3,}", "\n\n", s or "")
    s = re.sub(r"[ \t]+\n", "\n", s)
    return s.strip()


def _soup_to_md(soup) -> str:
    """BeautifulSoup → markdown；先把 <span class="formula" data-tex="..."> 换成 $…$ 占位符，
    避免 markdownify 把 LaTeX 里的 * _ \\ 转义掉。"""
    texs = []
    seen = set()
    for el in soup.find_all(attrs={"data-tex": True}):
        if id(el) in seen:
            continue
        seen.add(id(el))
        tex = el.get("data-tex") or ""
        token = "ZZFORMULA%dZZ" % len(texs)
        texs.append(tex)
        el.replace_with(token)
    md = _mdw(str(soup), heading_style="ATX", escape_asterisks=False)
    if texs:
        md = re.sub(r"ZZFORMULA(\d+)ZZ", lambda m: "$" + texs[int(m.group(1))] + "$", md)
    return _clean_md(md)


def convert_html(html_str: str, img_map=None, strip_answer_list=False) -> str:
    """把 Anki 卡片里的 HTML 转成 markdown；img_map: 原文件名 → 站点相对路径。"""
    soup = BeautifulSoup(html_str or "", "html.parser")
    for c in soup.find_all(string=lambda t: isinstance(t, Comment)):
        try:
            c.extract()
        except Exception:
            pass
    if img_map:
        for img in soup.find_all("img"):
            src = img.get("src") or ""
            base = os.path.basename(src)
            if base in img_map:
                img["src"] = img_map[base]
    if strip_answer_list:
        ps = soup.find_all("p")
        if ps:
            t = ps[0].get_text(" ", strip=True)
            # 形如「1. B 2. C 3. D ...」的选择题答案总表
            if re.match(r"^\s*\d+\s*[.．、]\s*[A-D]\b", t) and re.search(r"\d+\s*[.．、]\s*[A-D]\b", t[2:]):
                ps[0].decompose()
    return _soup_to_md(soup)


# ---------------------------------------------------------------- 数学一（keshuo 内嵌 JSON）
# 仅缺图（keshuo 留了「题图…未收录」占位）的题，用 Kaoyan-Math1-Papers 仓库里的图补齐
MATH1_FIG_EXTRA = {
    (2003, 7): "assets/math1/2003-q7.webp",
    (2005, 17): "assets/math1/2005-q17.webp",
    (2007, 3): "assets/math1/2007-q3.webp",
    (2008, 6): "assets/math1/2008-q6.webp",
    (2009, 2): "assets/math1/2009-q2.webp",
    (2015, 1): "assets/math1/2015-q1.webp",
    (2017, 4): "assets/math1/2017-q4.webp",
    (2024, 5): "assets/math1/2024-q5.webp",
}
MATH1_FIG_FIX = {
    # 年份: (题号, stem 中要替换的题图说明, 选项字母→图)
    (2001, 6): ("（题图：y=f(x) 的图形，离线单文件版未收录，可在线查看）", "assets/math1/2001-stem.webp",
                {"A": "assets/math1/2001-A.webp", "B": "assets/math1/2001-B.webp",
                 "C": "assets/math1/2001-C.webp", "D": "assets/math1/2001-D.webp"}),
    (2002, 9): (None, None,
                {"A": "assets/math1/2002-A.webp", "B": "assets/math1/2002-B.webp",
                 "C": "assets/math1/2002-C.webp", "D": "assets/math1/2002-D.webp"}),
    (2009, 3): ("（题图：f(x) 的图形，离线单文件版未收录，可在线查看）", "assets/math1/2009-stem.webp",
                {"A": "assets/math1/2009-A.webp", "B": "assets/math1/2009-B.webp",
                 "C": "assets/math1/2009-C.webp", "D": "assets/math1/2009-D.webp"}),
}


def build_math1():
    data = (KAOYAN / "keshuo-offline.html").read_text(encoding="utf-8")
    m = re.search(r"window\.__KESHUO_MATH__=(\{.*?\});\s*</script>", data, re.S)
    if not m:
        raise RuntimeError("keshuo-offline.html 中未找到 __KESHUO_MATH__")
    math = json.loads(m.group(1))
    cat = [c for c in math["catalog"] if c.get("subjectKey") == "math1"]
    sections = []
    for c in sorted(cat, key=lambda x: -x["year"]):
        paper = math["papers"][c["id"]]
        year = c["year"]
        qs = []
        for q in sorted(paper["questions"], key=lambda x: x["index"]):
            idx = q["index"]
            typ = q.get("type") or ""
            ans = (q.get("answer") or "").strip()
            analysis = (q.get("analysis") or "").strip()
            pitfalls = q.get("pitfalls") or []
            kp = q.get("keyPoint") or ""
            if pitfalls:
                analysis += "\n\n**易错点**\n" + "\n".join(
                    "%d. %s" % (i + 1, p) for i, p in enumerate(pitfalls))
            if kp:
                analysis += "\n\n**关键考点**：" + kp

            if typ == "选择题":
                opts = {k: (v or "") for k, v in (q.get("options") or {}).items()}
                key = re.sub(r"[^A-D]", "", ans)[:1]
                qobj = {
                    "id": "m1-%d-%d" % (year, idx), "num": idx, "type": "choice",
                    "typeLabel": "选择题", "stem": (q.get("stem") or "").strip(),
                    "options": opts, "answer": key or ans, "key": key, "mode": "single",
                    "analysis": analysis, "topic": kp or ("%d 年数学一 · 第 %d 题" % (year, idx)),
                }
            else:
                qobj = {
                    "id": "m1-%d-%d" % (year, idx), "num": idx, "type": "solution",
                    "typeLabel": "填空题" if typ == "填空题" else "解答题",
                    "stem": (q.get("stem") or "").strip(), "options": {},
                    "answer": ans, "key": "", "mode": "free",
                    "analysis": analysis, "topic": kp or ("%d 年数学一 · 第 %d 题" % (year, idx)),
                }
            fix = MATH1_FIG_FIX.get((year, idx))
            if fix:
                note, stem_img, opt_imgs = fix
                if note and stem_img:
                    qobj["stem"] = qobj["stem"].replace(note, "![题图](%s)" % stem_img)
                    if "![题图]" not in qobj["stem"]:
                        qobj["stem"] += "\n\n![题图](%s)" % stem_img
                if opt_imgs:
                    qobj["options"] = {k: "![选项 %s](%s)" % (k, path) for k, path in opt_imgs.items()}
            fig_extra = MATH1_FIG_EXTRA.get((year, idx))
            if fig_extra:
                hit = [False]

                def _repl(m):
                    if not hit[0]:
                        hit[0] = True
                        return "![题图](%s)" % fig_extra
                    return ""

                qobj["stem"] = re.sub(r"（题图：[^）]*）", _repl, qobj["stem"], count=1)
                if not hit[0]:
                    qobj["analysis"] = re.sub(r"（题图：[^）]*）", _repl, qobj["analysis"], count=1)
                else:
                    qobj["analysis"] = re.sub(r"（题图：[^）]*）", "", qobj["analysis"])
            qs.append(qobj)
        sections.append({"id": "m1-%d" % year, "title": "%d 年" % year, "questions": qs})
    return {
        "id": "m1", "lib": "math1", "name": "数学一真题", "icon": "📕",
        "source": "keshuo-offline.html（__KESHUO_MATH__）",
        "desc": "1987–2026 年考研数学一真题 · 选择 / 填空 / 解答（含答案与解析）",
        "sections": sections,
    }


# ---------------------------------------------------------------- 英语一（keshuo 内嵌语料）
ENG_TYPE_LABEL = {"cloze": "完形填空", "reading": "阅读理解", "new_type": "新题型"}


def build_english1():
    data = (KAOYAN / "keshuo-offline.html").read_text(encoding="utf-8")
    m = re.search(r"window\.__KESHUO_CORPUS__=(\{.*?\});\s*</script>", data, re.S)
    if not m:
        raise RuntimeError("keshuo-offline.html 中未找到 __KESHUO_CORPUS__")
    corp = json.loads(m.group(1))
    ex = corp["exams"]
    eids = []
    for y in range(1998, 2010):
        if str(y) in ex:
            eids.append(str(y))
    for y in range(2010, 2027):
        if ("%d-1" % y) in ex:
            eids.append("%d-1" % y)
    sections = []
    for eid in sorted(eids, key=lambda s: -int(s[:4])):
        year = int(eid[:4])
        exam = ex[eid]
        materials = {}
        qs = []
        for a in exam["articles"]:
            aid = a["id"]
            mat = {
                "title": a.get("title") or "",
                "type": a.get("type") or "",
                "section": a.get("section") or "",
                "paragraphs": a.get("paragraphs") or [],
                "translations": a.get("translations") or [],
            }
            if a.get("instructions"):
                mat["instructions"] = a["instructions"]
            pb = a.get("partB")
            if pb:
                mat["partB"] = {
                    "kind": pb.get("kind") or "",
                    "label": pb.get("label") or "",
                    "instructions": pb.get("instructions") or "",
                    "passage": pb.get("passage") or [],
                    "options": [{"label": o.get("label") or "", "text": o.get("text") or ""}
                                for o in (pb.get("options") or [])],
                    "order": pb.get("order") or [],
                }
                mat["translations"] = []
            materials[aid] = mat
            base_label = ENG_TYPE_LABEL.get(a.get("type"), "选择题")
            for q in a.get("questions") or []:
                num = q.get("number")
                opts, opt_tr = {}, {}
                for o in q.get("options") or []:
                    lab = (o.get("label") or "").strip()
                    if not lab:
                        continue
                    opts[lab] = o.get("text") or ""
                    if o.get("translation"):
                        opt_tr[lab] = o["translation"]
                ans = (q.get("answer") or "").strip().upper()
                key = re.sub(r"[^A-D]", "", ans)[:1]
                stem = (q.get("stem") or "").strip()
                if not stem:
                    stem = "第 %s 空" % num if a.get("type") == "cloze" else "第 %s 题" % num
                qobj = {
                    "id": "en1-%d-%s" % (year, num), "num": int(num) if str(num).isdigit() else num,
                    "type": "choice", "typeLabel": base_label, "stem": stem,
                    "options": opts, "answer": ans, "key": key, "mode": "single",
                    "analysis": (q.get("explanation") or "").strip(),
                    "topic": a.get("title") or base_label, "materialId": aid,
                }
                if opt_tr:
                    qobj["optTrans"] = opt_tr
                if q.get("stemTranslation"):
                    qobj["stemTrans"] = q["stemTranslation"]
                qs.append(qobj)
            if pb:
                label = pb.get("label") or ""
                opt_map = {o.get("label") or "": o.get("text") or "" for o in (pb.get("options") or [])}
                for bl in pb.get("blanks") or []:
                    num = bl.get("number")
                    ans = (bl.get("answer") or "").strip().upper()
                    key = re.sub(r"[^A-G]", "", ans)[:1]
                    stem = (bl.get("stem") or "").strip() or "第 %s 题（%s）" % (num, label)
                    qs.append({
                        "id": "en1-%d-%s" % (year, num), "num": int(num) if str(num).isdigit() else num,
                        "type": "choice", "typeLabel": "新题型 · " + label, "stem": stem,
                        "options": opt_map, "answer": ans, "key": key, "mode": "single",
                        "analysis": "", "topic": label, "materialId": aid,
                    })
        qs.sort(key=lambda x: x["num"])
        sections.append({"id": "en1-%d" % year, "title": "%d 年英语一" % year,
                         "materials": materials, "questions": qs})
    return {
        "id": "en1", "lib": "english1", "name": "英语一真题", "icon": "📘",
        "source": "keshuo-offline.html（__KESHUO_CORPUS__）",
        "desc": "1998–2026 年考研英语一真题 · 完形 / 阅读 / 新题型（含译文、答案与解析）",
        "sections": sections,
    }


# ---------------------------------------------------------------- 408（Anki 包）
def _fallback_options(soup, opts):
    """选项不在 .choice 里时（个别年份/真题），从段落中提取 A．/A. 选项。
    支持两种排法：每项一段（2012-16 等）；或一项里挤着 4 个选项（2013-40、2015-1）。"""
    ps = list(soup.find_all("p"))
    indiv = []
    for p in ps:
        t = p.get_text(" ", strip=True)
        if re.match(r"^[A-E]\s*[.．、]\s*", t):
            labs = re.findall(r"[A-E]\s*[.．、]\s*", t)
            if len(labs) == 1:
                indiv.append(p)
    if len({p.get_text(" ", strip=True)[0] for p in indiv}) >= 3:
        for p in indiv:
            t = p.get_text(" ", strip=True)
            mm = re.match(r"^([A-E])\s*[.．、]\s*(.*)$", t)
            if mm and mm.group(1) not in opts:
                opts[mm.group(1)] = mm.group(2).strip()
            p.decompose()
        return
    # 同一段里挤着多个选项
    for p in ps:
        t = p.get_text(" ", strip=True)
        if not t:
            continue
        labels = {m.group(0).strip()[0] for m in re.finditer(r"[A-E]\s*[.．、]\s*", t)}
        if len(labels) < 3:
            continue
        first_m = re.search(r"[A-E]\s*[.．、]\s*", t)
        prefix = t[:first_m.start()].strip() if first_m else ""
        parts = re.split(r"(?=[A-E]\s*[.．、]\s*)", t[first_m.start():] if first_m else t)
        vals = []
        for x in parts:
            x = x.strip()
            if not x:
                continue
            mm = re.match(r"^[A-E]\s*[.．、]\s*(.*)$", x)
            if mm:
                vals.append(mm.group(1).strip())
            elif vals:
                vals[-1] = (vals[-1] + " " + x).strip()
        if len(vals) >= 3:
            # 去掉选项后面误粘进来的下一节标题
            vals[-1] = re.split(r"二、综合应用题|二、\s*综合|一、单项选择题", vals[-1])[0].strip()
            if prefix:
                newp = soup.new_tag("p")
                newp.string = prefix
                p.insert_before(newp)
            for i, val in enumerate(vals[:4]):
                opts["ABCD"[i]] = val
            p.decompose()
            return


def _extract_missing_options(soup, opts):
    """个别题在 .choices 之外还有遗漏选项（如 2013-22 的 D、2015-30 的 C/D）。"""
    for p in list(soup.find_all("p")):
        if p.find_parent("div", class_="choices"):
            continue
        t = p.get_text(" ", strip=True)
        t2 = re.sub(r"^\s*\d+\s*[.．、]\s*(?:（续）)?\s*", "", t).strip()
        if not re.match(r"^[A-E]\s*[.．、]\s*", t2):
            continue
        parts = re.split(r"(?=[A-E]\s*[.．、]\s*)", t2)
        added = False
        for x in parts:
            mm = re.match(r"^([A-E])\s*[.．、]\s*(.*)$", x.strip())
            if mm and mm.group(1) not in opts and mm.group(2).strip():
                opts[mm.group(1)] = mm.group(2).strip()
                added = True
        if added:
            p.decompose()


def _read_anki_notes(apkg_path: Path):
    with tempfile.TemporaryDirectory() as td:
        with zipfile.ZipFile(apkg_path) as z:
            z.extract("collection.anki2", td)
            media = json.loads(z.read("media").decode("utf-8"))
        con = sqlite3.connect(os.path.join(td, "collection.anki2"))
        rows = con.execute("select mid, flds from notes").fetchall()
        con.close()
    return rows, media


def build_cs408():
    apkg = KAOYAN / "试卷/anki/CS408-Past-Exams-Full-Guide-20261109.apkg"
    rows, media = _read_anki_notes(apkg)
    img_map = {name: "assets/cs408/" + name.rsplit(".", 1)[0] + ".webp" for name in media.values()}
    by_year = defaultdict(dict)
    anomalies = []
    for mid, flds in rows:
        if mid != 648378437:
            continue
        f = flds.split("\x1f")
        if len(f) < 6:
            continue
        title = f[0]
        m = re.match(r"^(\d{4})\s*·\s*(\S+?)\s*·\s*第\s*(\d+)\s*题", title)
        if not m:
            anomalies.append(("title", title[:40]))
            continue
        year, typ, num = int(m.group(1)), m.group(2).strip(), int(m.group(3))
        sr = json.loads(html.unescape(f[5]))
        soup = BeautifulSoup(f[1] or "", "html.parser")
        for c in soup.find_all(string=lambda t: isinstance(t, Comment)):
            try:
                c.extract()
            except Exception:
                pass
        opts = {}
        for ch in soup.select(".choice"):
            b = ch.find("b")
            sp = ch.find("span")
            lab = (b.get_text(strip=True).rstrip(".．、") if b else "")
            txt = convert_html(str(sp), img_map) if sp is not None else ""
            if lab:
                opts[lab] = txt
        for d in soup.select(".choices"):
            d.decompose()
        if not opts:
            _fallback_options(soup, opts)
        _extract_missing_options(soup, opts)
        stem = convert_html(str(soup), img_map)
        stem = re.sub(r"^\s*%d\s*[.．、]\s*" % num, "", stem, count=1)
        if typ == "单选题" and not opts:
            opts = {k: "（选项见图）" for k in "ABCD"}

        asoup = BeautifulSoup(f[2] or "", "html.parser")
        ps = asoup.find_all("p")
        if ps:
            t = ps[0].get_text(" ", strip=True)
            if re.match(r"^\s*\d+\s*[.．、]\s*[A-D]\b", t) and re.search(r"\d+\s*[.．、]\s*[A-D]\b", t[2:]):
                ps[0].decompose()
        ans_md = convert_html(str(asoup), img_map)
        if typ == "单选题":
            key = re.sub(r"[^A-D]", "", ((sr.get("answer") or {}).get("value") or ""))[:1]
            if not key or len(opts) < 2:
                anomalies.append(("choice", year, num, key, list(opts)))
                continue
            qobj = {
                "id": "cs408-%d-%d" % (year, num), "num": num, "type": "choice",
                "typeLabel": "单选题", "stem": stem, "options": opts,
                "answer": key, "key": key, "mode": "single", "analysis": ans_md,
                "topic": "%d 年真题 · 第 %d 题" % (year, num),
            }
        else:
            qobj = {
                "id": "cs408-%d-%d" % (year, num), "num": num, "type": "freeform",
                "typeLabel": "综合应用题", "stem": stem, "options": {},
                "answer": "", "key": "", "mode": "free", "analysis": ans_md,
                "topic": "%d 年真题 · 第 %d 题" % (year, num),
            }
        by_year[year][num] = qobj
    sections = []
    for year in sorted(by_year):
        qs = [by_year[year][n] for n in sorted(by_year[year])]
        sections.append({"id": "cs408-%d" % year, "title": "%d 年真题" % year, "questions": qs})
    if anomalies:
        print("  [408 anomalies]", anomalies[:8], "total", len(anomalies))
    return {
        "id": "cs408", "lib": "cs408", "name": "408 真题", "icon": "💻",
        "source": "试卷/anki/CS408-Past-Exams-Full-Guide-20261109.apkg",
        "desc": "2009–2026 年 408 计算机统考真题 · 单选 + 综合应用题（含答案与解析）",
        "sections": sections,
    }


# ---------------------------------------------------------------- 政治（Anki 包）
POL_OPT_RE = re.compile(r"(?=[A-E][、.．]\s*)")


def parse_politics_question(qhtml, img_map):
    soup = BeautifulSoup(qhtml or "", "html.parser")
    for c in soup.find_all(string=lambda t: isinstance(t, Comment)):
        try:
            c.extract()
        except Exception:
            pass
    opts = {}
    chs = soup.select(".choice")
    if chs:
        for idx, ch in enumerate(chs):
            b = ch.find("b")
            sp = ch.find("span")
            # 个别年份原卷选项字母排印重复（如 2005-3 两个 C），按出现顺序赋 A/B/C/D/E
            lab = "ABCDE"[idx] if idx < 5 else (b.get_text(strip=True).rstrip(".．、") if b else "")
            txt = convert_html(str(sp), img_map) if sp is not None else ""
            if lab:
                opts[lab] = txt
        for d in soup.select(".choices"):
            d.decompose()
    else:
        # 2005 等年份选项写在段落里：A、xxx B、xxx ...
        for p in list(soup.find_all("p")):
            txt = p.get_text(" ", strip=True)
            if not txt:
                continue
            parts = [x.strip() for x in POL_OPT_RE.split(txt) if x.strip()]
            labs = [re.match(r"^([A-E])[、.．]\s*(.*)$", x) for x in parts]
            if sum(1 for x in labs if x) >= 3:
                for mm in labs:
                    if mm:
                        opts[mm.group(1)] = mm.group(2).strip()
                p.decompose()
    for img in soup.find_all("img"):
        src = img.get("src") or ""
        base = os.path.basename(src)
        if base in img_map:
            img["src"] = img_map[base]
    stem = _soup_to_md(soup)
    return stem, opts


def build_politics():
    apkg = KAOYAN / "试卷/anki/Politics-Past-Exams-2003-2026-20261203.apkg"
    rows, media = _read_anki_notes(apkg)
    img_map = {name: "assets/politics/" + name.rsplit(".", 1)[0] + ".webp" for name in media.values()}
    by_year = defaultdict(dict)
    anomalies = []
    for mid, flds in rows:
        if mid != 648378437:
            continue
        f = flds.split("\x1f")
        if len(f) < 6:
            continue
        title = f[0]
        m = re.match(r"^(\d{4})\s*·\s*(\S+?)\s*·\s*第\s*(\d+)\s*题", title)
        if not m:
            anomalies.append(("title", title[:40]))
            continue
        year, typ, num = int(m.group(1)), m.group(2).strip(), int(m.group(3))
        stem, opts = parse_politics_question(f[1], img_map)
        stem = re.sub(r"^\s*%d\s*[、.．]\s*" % num, "", stem, count=1)
        asoup = BeautifulSoup(f[2] or "", "html.parser")
        for c in asoup.find_all(string=lambda t: isinstance(t, Comment)):
            try:
                c.extract()
            except Exception:
                pass
        a_text = asoup.get_text("\n", strip=True)
        ans_md = convert_html(f[2] or "", img_map)
        if typ in ("单选题", "多选题"):
            am = re.search(r"【(?:参考|标准)?答案】\s*[.．]?\s*([A-E]+)", a_text)
            if not am:
                am = re.search(r"答案[】\]]\s*[.．]?\s*([A-E]+)", a_text)
            key = "".join(sorted(set(am.group(1)))) if am else ""
            if not key or len(opts) < 2:
                anomalies.append(("choice", year, num, typ, key, len(opts), a_text[:30]))
                continue
            # 去掉开头那行【答案】/【参考答案】，解析正文留下
            ana = re.sub(
                r"^\s*(?:\d+\s*[、.．]\s*)?【(?:参考|标准)?答案】[^\n]*\n*",
                "", ans_md, count=1)
            mode = "multi" if typ == "多选题" or len(key) > 1 else "single"
            qobj = {
                "id": "zz-%d-%d" % (year, num), "num": num, "type": "choice",
                "typeLabel": typ, "stem": stem, "options": opts,
                "answer": key, "key": key, "mode": mode,
                "analysis": ana or ans_md, "topic": "",
            }
        else:
            qobj = {
                "id": "zz-%d-%d" % (year, num), "num": num, "type": "solution",
                "typeLabel": typ, "stem": stem, "options": {},
                "answer": "", "key": "", "mode": "free",
                "analysis": ans_md, "topic": "",
            }
        if num in by_year[year]:
            anomalies.append(("dup", year, num))
        by_year[year][num] = qobj
    sections = []
    for year in sorted(by_year):
        qs = [by_year[year][n] for n in sorted(by_year[year])]
        sections.append({"id": "zz-%d" % year, "title": "%d 年" % year, "questions": qs})
    if anomalies:
        print("  [政治 anomalies]", anomalies[:10], "total", len(anomalies))
    return {
        "id": "zz", "lib": "politics", "name": "政治真题", "icon": "📋",
        "source": "试卷/anki/Politics-Past-Exams-2003-2026-20261203.apkg",
        "desc": "2003–2026 年考研政治真题 · 单选 / 多选 / 材料分析（含参考答案与解析）",
        "sections": sections,
    }


def build_exams():
    return [build_math1(), build_english1(), build_cs408(), build_politics()]


if __name__ == "__main__":
    libs = build_exams()
    total = 0
    for s in libs:
        n = sum(len(sec["questions"]) for sec in s["sections"])
        total += n
        print("%s: %d 套 / %d 题" % (s["name"], len(s["sections"]), n))
        for sec in s["sections"][:2]:
            print("   ", sec["title"], len(sec["questions"]), "题")
    print("真题合计", total)

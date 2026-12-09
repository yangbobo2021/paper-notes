"""Migrate a source PDF and the current classic bilingual layout into a V1 package."""

import argparse
from base64 import b64decode
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import re
import sqlite3

from paperpack import json_at, json_bytes, pack
from paper_layout import require

ANCHORS = {"data-paper-sentence": "anchors", "data-paper-first": "starts", "data-paper-target": "targets"}
GEOMETRY = {"--x": "x", "--y": "y", "--w": "width", "--h": "height", "--f": "size"}
DETAILS = {"aria-label": "label", "lang": "language", "href": "href", "scope": "scope",
           "colspan": "colSpan", "rowspan": "rowSpan", "data-line": "lineNumber"}
FACES = {"Paper Libertine": "lib", "Paper Libertine Bold": "lib-b", "Paper Libertine Italic": "lib-i",
         "Paper Libertine Bold Italic": "lib-bi", "Paper Biolinum": "bio",
         "Paper Inconsolata": "mono", "Paper Inconsolata Bold": "mono-b"}


class Tree(HTMLParser):
    def __init__(self, markup):
        super().__init__(convert_charrefs=True)
        self.stack = [("root", {}, [])]
        self.feed(markup)
        self.close()
        require(len(self.stack) == 1, "incomplete legacy HTML")

    def handle_starttag(self, tag, attrs):
        child = (tag, dict(attrs), [])
        self.stack[-1][2].append(child)
        if tag not in {"img", "br", "hr", "input", "meta", "link", "wbr"}:
            self.stack.append(child)

    def handle_endtag(self, tag):
        require(len(self.stack) > 1 and self.stack[-1][0] == tag, f"unbalanced legacy element: {tag}")
        self.stack.pop()

    def handle_data(self, text):
        self.stack[-1][2].append(text)


def old_data(path):
    return json_at({"source": path.read_bytes()}, "source")


def old_geometry(css):
    result = {}
    for declaration in css.split(";"):
        style, value = declaration.split(":", 1)
        if style in GEOMETRY:
            result[GEOMETRY[style]] = float(value)
        else:
            require(style == "color", "unsupported positioned property in legacy HTML")
            result["color"] = "#" + "".join(c * 2 for c in value[1:]) if len(value) == 4 else value
    return result


def packet(snapshot, html_path, index_path, pdf_path):
    html = html_path.read_text(encoding="utf8")
    index = old_data(index_path)
    payload = {
        "manifest.json": json_bytes({"format": "paper-notes", "version": 1, "documentId": index["document_id"],
                                    "title": index["title"], "titleZh": index["title_zh"]}),
        "source.pdf": pdf_path.read_bytes(),
    }
    fonts = []
    for family, raw, ascent, descent, gap in re.findall(
        r'@font-face\{font-family:"([^"]+)";src:url\(data:font/woff2;base64,([^)]*)\)[^}]*'
        r'ascent-override:([\d.]+)%;descent-override:([\d.]+)%;line-gap-override:([\d.]+)%;}', html
    ):
        key = FACES[family]
        name = f"assets/font-{key}.woff2"
        payload[name] = b64decode(raw, validate=True)
        fonts.append({"id": key, "family": family, "asset": name, "ascent": float(ascent),
                      "descent": float(descent), "lineGap": float(gap),
                      "fallback": "mono" if key.startswith("mono") else "sans" if key == "bio" else "serif"})
    require(len(fonts) == len(FACES), "missing the legacy font subset")

    def node(value):
        if isinstance(value, str):
            return value
        tag, attributes, children = value
        roles = attributes.get("class", "").split()
        anchors = {name: attributes[key].split() for key, name in ANCHORS.items() if key in attributes}
        if "paper-line" in roles:
            return {"type": "line", "items": list(map(node, children))}
        if "paper-word" in roles:
            key = next(role[8:] for role in roles if role.startswith("paper-f-"))
            run = {"type": "text", "text": "".join(children), **old_geometry(attributes["style"]), **anchors}
            if key in FACES.values():
                run["font"] = key
            return run
        if "paper-rule" in roles:
            return {"type": "rule", **old_geometry(attributes["style"])}
        if tag == "img":
            prefix = "data:image/png;base64,"
            require(attributes["src"].startswith(prefix), "legacy image is not embedded PNG")
            raw = b64decode(attributes["src"][len(prefix):], validate=True)
            name = "assets/image-" + sha256(raw).hexdigest()[:20] + ".png"
            payload[name] = raw
            image = {"type": "image", "asset": name, "pixelWidth": int(attributes["width"]),
                     "pixelHeight": int(attributes["height"]), "alt": attributes["alt"], **anchors}
            if "style" in attributes:
                image.update(old_geometry(attributes["style"]))
            elif roles:
                image["roles"] = roles
            return image
        block = {"type": "element", "tag": tag, "items": list(map(node, children)), **anchors}
        if roles:
            block["roles"] = roles
        for role, box in {
            "zh-paper-title": [54, 68, 504],
            "zh-running-head": [54, 48, 504],
            "zh-paper-license": [54, 616, 240],
            "zh-paper-page-num": [0, 754, 612],
        }.items():
            if role in roles:
                block["box"] = box
        if "zh-paper-column" in roles:
            if "full" in roles:
                block["box"] = [54, 72, 504]
            else:
                y = 272 if "title-page" in roles else 331 if "issue-page" in roles else 73
                block["box"] = [318 if "right" in roles else 54, y, 240]
        for key, name in DETAILS.items():
            if key in attributes:
                block[name] = int(attributes[key]) if key in {"colspan", "rowspan", "data-line"} else attributes[key]
        return block

    views = {}
    for lang, key in (("en", "paper"), ("zh", "paper-zh")):
        main = re.search(r'<main\b[^>]*\bid="paper-reader"[^>]*>(.*?)</main>', html, re.S)[1]
        tree = Tree(main).stack[0][2]
        stage = next(row for row in tree if isinstance(row, tuple) and row[1].get("data-paper-view") == key)
        pages = [child for child in stage[2] if isinstance(child, tuple) and "paper-page" in child[1].get("class", "").split()]
        views[lang] = [{"number": int(page[1]["id"].rsplit("-", 1)[1]), "width": 612, "height": 792,
                        "items": list(map(node, next(c[2] for c in page[2] if isinstance(c, tuple) and
                                                    c[1].get("class") == "paper-canvas")))}
                       for page in pages]
    sentences = [{"id": row["id"], "en": row["en"], "zh": row["zh"], "page": row["source_page"],
                  "endPage": row["source_page_end"], "kind": row["kind"], "section": row["section"]} for row in index["pairs"]]
    with sqlite3.connect("file:" + snapshot.as_posix() + "?mode=ro", uri=True) as db:
        db.row_factory = sqlite3.Row
        document = db.execute("SELECT slug,toc FROM documents WHERE slug='shardstore'").fetchone()
        require(document is not None, "missing ShardStore in baseline snapshot")
        toc = json_at({"toc": document["toc"].encode()}, "toc")
        rows = db.execute("""SELECT n.* FROM notes n JOIN sentences s
            ON s.document=n.document AND s.id=n.sentence_id WHERE n.document=? ORDER BY s.position,n.id""", (document["slug"],))
        annotations = []
        for row in rows:
            # Migration IDs are stable across restaging the same paper snapshot.
            key = "note-" + sha256(f'{index["document_id"]}:{row["id"]}'.encode()).hexdigest()[:24]
            rounds = [{"id": f'{key}-r-{r["id"]}', "question": r["question"], "askedAt": r["asked_at"],
                       "answer": r["answer"], "answeredAt": r["answered_at"], "reviewedAt": r["reviewed_at"]}
                      for r in db.execute("SELECT * FROM rounds WHERE note_id=? ORDER BY id", (row["id"],))]
            annotations.append({"id": key, "sentenceId": row["sentence_id"], "body": row["body"],
                                "createdAt": row["created_at"], "updatedAt": row["updated_at"], "version": row["version"],
                                "rounds": rounds})
    payload["layout.json"] = json_bytes({"fonts": fonts, "toc": toc, "views": views})
    payload["sentences.json"] = json_bytes(sentences)
    payload["annotations.json"] = json_bytes(annotations)
    return payload


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("snapshot", "html", "index", "pdf", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    result = pack(args.output, packet(args.snapshot.resolve(), args.html, args.index, args.pdf))
    print(f'{result["document"]["pages"]} pages per language, '
          f'{len(result["document"]["sentences"])} anchors, {len(result["annotations"])} annotations')

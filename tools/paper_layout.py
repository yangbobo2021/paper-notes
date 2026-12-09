"""Validate and render the public V1 page description."""

from base64 import b64encode
from html import escape
from math import isfinite
from pathlib import Path
import re
import struct

ID = re.compile(r"[A-Za-z0-9_-]+")
TAGS = frozenset("a code div figure figcaption footer h1 h2 h3 header li p pre small span strong em table thead tbody tr th td ul ol sup sub".split())
ROLES = frozenset("""
zh-paper-title zh-running-head zh-paper-column left right full title-page issue-page
zh-paper-license zh-paper-page-num zh-paper-sentence zh-paper-par zh-paper-list-item
zh-paper-reference zh-paper-legend zh-paper-figure zh-paper-meta zh-paper-code-pair
zh-paper-pin primary-art inline-art desc group number code-line
""".split())
POSITIONED_ROLES = {"zh-paper-title", "zh-running-head", "zh-paper-license", "zh-paper-page-num", "zh-paper-column"}
FALLBACKS = {"serif": "Georgia,serif", "sans": "ui-sans-serif,sans-serif", "mono": "ui-monospace,monospace"}
TABLE_CHILDREN = {"table": {"thead", "tbody", "tr"}, "thead": {"tr"}, "tbody": {"tr"}, "tr": {"th", "td"}}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def fields(obj, required, optional=()):
    require(isinstance(obj, dict), "expected an object")
    missing = set(required) - obj.keys()
    extra = obj.keys() - set(required) - set(optional)
    require(not missing and not extra, f"missing fields {sorted(missing)}; unknown fields {sorted(extra)}")
    return obj


def string(value, what, nonempty=True):
    require(isinstance(value, str) and (not nonempty or value.strip()) and "\0" not in value, f"invalid {what}")
    return value


def ident(value):
    require(isinstance(value, str) and len(value) <= 128 and ID.fullmatch(value), "invalid anchor or record ID")
    return value


def items(value):
    require(isinstance(value, list), "expected an array")
    return value


def unique(values, what):
    require(len(values) == len(set(values)), f"duplicate {what}")


def integer(value, what):
    require(type(value) is int and 0 < value <= 2147483647, f"invalid {what}")
    return value


def number(value, what, minimum=-10000):
    require(type(value) in (float, int) and minimum <= value <= 10000 and isfinite(value), f"invalid {what}")
    return format(value, ".12g")


def attrs(values):
    return "".join(f' {key}="{escape(str(value), quote=True)}"' for key, value in values.items())


def roles(values):
    return " ".join(role for role in items(values) if valid_role(role))


def valid_role(role):
    require(isinstance(role, str) and (role in ROLES or re.fullmatch(r"zh-(?:figure|diagram)-[0-9]+", role)), "unknown flow role")
    return True


def data_url(mime, body):
    return f"data:{mime};base64," + b64encode(body).decode("ascii")


def points(node, coordinates):
    css = {"x": "x", "y": "y", "width": "w", "height": "h", "size": "f"}
    return ";".join(f"--{css[key]}:{number(node[key], key, -10000 if key in ('x', 'y') else .001)}" for key in coordinates)


class Renderer:
    def __init__(self, layout, sentences, assets):
        fields(layout, ("fonts", "toc", "views"))
        self.assets = assets
        self.ids = {ident(s["id"]) for s in sentences}
        self.fonts = {}
        self.font_css = []
        self.used_images = {}
        for font in items(layout["fonts"]):
            fields(font, ("id", "family", "asset", "ascent", "descent", "lineGap"), ("fallback",))
            key, family = ident(font["id"]), string(font["family"], "font family")
            require(key not in self.fonts and re.fullmatch(r"[A-Za-z0-9 _-]+", family), "invalid or duplicate font")
            name = string(font["asset"], "font asset")
            raw = assets.get(name, b"")
            require(name.endswith(".woff2") and raw.startswith(b"wOF2"), "missing or invalid WOFF2")
            metrics = ";".join(f"{css}-override:{number(font[key], key, 0)}%" for key, css in
                               (("ascent", "ascent"), ("descent", "descent"), ("lineGap", "line-gap")))
            fallback = string(font.get("fallback", "serif"), "font fallback")
            require(fallback in FALLBACKS, "unsupported font fallback")
            url = data_url("font/woff2", raw)
            self.font_css.append(f'@font-face{{font-family:"{family}";src:url({url}) format("woff2");font-display:swap;{metrics};}}')
            self.font_css.append(f'.paper-f-{key}{{font-family:"{family}",{FALLBACKS[fallback]};}}')
            self.fonts[key] = family
        self.toc = items(layout["toc"])
        unique([ident(fields(x, ("id", "label"))["id"]) for x in self.toc], "table of contents entry")
        for item in self.toc:
            string(item["label"], "section label")
        fields(layout["views"], ("en", "zh"))
        self.views = layout["views"]

    def anchors(self, node):
        attributes = {}
        bound = [ident(key) for key in items(node.get("anchors", []))]
        begins = [ident(key) for key in items(node.get("starts", []))]
        targets = [ident(key) for key in items(node.get("targets", []))]
        require(set(bound) <= self.ids and set(begins) <= set(bound), "unknown or unbound sentence start")
        unique(bound, "fragment anchor")
        if bound:
            attributes["data-paper-sentence"] = " ".join(bound)
        if begins:
            attributes["data-paper-first"] = " ".join(begins)
            attributes["tabindex"] = 0
        if targets:
            attributes["data-paper-target"] = " ".join(targets)
        self.starts.extend(begins)
        self.targets.extend(targets)
        return attributes

    def item(self, node, depth=0, lane="en"):
        require(depth < 64, "layout nesting exceeds 63 levels")
        if isinstance(node, str):
            return escape(string(node, "layout text", False), quote=False)
        require(isinstance(node, dict), "malformed layout item")
        kind = node.get("type")
        shared = ("anchors", "starts", "targets")
        if kind == "line":
            fields(node, ("type", "items"))
            require(lane == "en" and all((isinstance(x, str) and not x.strip()) or
                    (isinstance(x, dict) and x.get("type") == "text") for x in items(node["items"])), "invalid facsimile line")
            return '<div class="paper-line">' + self.children(node, depth, lane) + '</div>'
        if kind == "text":
            fields(node, ("type", "text", "x", "y", "width", "size", "color"), (*shared, "font"))
            require(lane == "en", "fixed text belongs to the English view")
            color = string(node["color"], "text color")
            require(re.fullmatch(r"#[a-fA-F0-9]{6}", color), "invalid text color")
            font = node.get("font")
            require(font is None or (ident(font) in self.fonts), "unknown font ID")
            style = points(node, ("x", "y", "width", "size")) + f";color:{color}"
            values = {"class": f"paper-word paper-f-{font}" if font else "paper-word", "style": style, **self.anchors(node)}
            value = escape(string(node["text"], "fixed text", False), quote=False)
            return f'<span{attrs(values)}>{value}</span>'
        if kind == "rule":
            fields(node, ("type", "x", "y", "width", "height"))
            require(lane == "en", "fixed rules belong to the English view")
            values = {"class": "paper-rule", "aria-hidden": "true", "style": points(node, ("x", "y", "width", "height"))}
            return f'<i{attrs(values)}></i>'
        if kind == "image":
            return self.image(node, lane, shared)
        require(kind == "element" and lane == "zh", "unsupported layout item")
        return self.element(node, depth, lane, shared)

    def image(self, node, lane, shared):
        fixed = ("x", "y", "width", "height") if lane == "en" else ()
        fields(node, ("type", "asset", "pixelWidth", "pixelHeight", "alt", *fixed), (*shared, "roles"))
        asset = string(node["asset"], "image asset")
        width = integer(node["pixelWidth"], "image width")
        height = integer(node["pixelHeight"], "image height")
        raw = self.assets.get(asset, b"")
        require(asset.endswith(".png") and len(raw) >= 24 and raw.startswith(b"\x89PNG\r\n\x1a\n")
                and raw[12:16] == b"IHDR" and struct.unpack(">II", raw[16:24]) == (width, height), "PNG missing or wrong dimensions")
        if asset not in self.used_images:
            self.used_images[asset] = data_url("image/png", raw)
        values = {
            "class": "paper-art" if fixed else roles(node.get("roles", [])),
            "width": width, "height": height, "alt": string(node["alt"], "image alt", False),
            "loading": "lazy", "src": self.used_images[asset], **self.anchors(node),
        }
        if fixed:
            values["style"] = points(node, fixed)
        return f"<img{attrs(values)}>"

    def children(self, node, depth, lane):
        return "".join(self.item(child, depth + 1, lane) for child in items(node["items"]))

    def element(self, node, depth, lane, shared):
        fields(node, ("type", "tag", "items"), (*shared, "roles", "box", "label", "language", "href", "rowSpan", "colSpan", "scope", "lineNumber"))
        tag = string(node["tag"], "flow tag")
        require(tag in TAGS, "unsupported flow tag")
        classes = roles(node.get("roles", []))
        values = ({"class": classes} if classes else {}) | self.anchors(node)
        require(not POSITIONED_ROLES.intersection(classes.split()) or "box" in node, "positioned flow element requires a box")
        if "box" in node:
            box = items(node["box"])
            require(len(box) == 3, "flow box requires x, y and width")
            x, y, width = [number(v, "flow box", .001 if index == 2 else -10000) for index, v in enumerate(box)]
            values["style"] = f"position:absolute;left:calc({x} * var(--pt));top:calc({y} * var(--pt));width:calc({width} * var(--pt));"
        if "href" in node:
            href = string(node["href"], "link")
            require(tag == "a" and re.fullmatch(r"(?:#[\w-]+|https?://[^\s]+)", href), "unsupported document link")
            values["href"] = href
        for key, name in (("label", "aria-label"), ("language", "lang"), ("scope", "scope")):
            if key in node:
                values[name] = string(node[key], key)
        for key, name in (("rowSpan", "rowspan"), ("colSpan", "colspan"), ("lineNumber", "data-line")):
            if key in node:
                require(key == "lineNumber" or tag in {"th", "td"}, "span can only be assigned to a table cell")
                values[name] = integer(node[key], key)
        if tag in TABLE_CHILDREN:
            require(all((isinstance(x, str) and not x.strip()) or
                        (isinstance(x, dict) and x.get("tag") in TABLE_CHILDREN[tag]) for x in items(node["items"])),
                    "invalid table structure")
        return f"<{tag}{attrs(values)}>{self.children(node, depth, lane)}</{tag}>"

    def view(self, lane):
        self.starts, self.targets = [], []
        pages, geometry = [], []
        for page in items(self.views[lane]):
            fields(page, ("number", "width", "height", "items"))
            index = integer(page["number"], "page label")
            width, height = number(page["width"], "page width", 1), number(page["height"], "page height", 1)
            geometry.append((index, width, height))
            extra = '' if lane == 'en' else ' zh-paper-page'
            prefix = '' if lane == 'en' else 'zh-'
            language = '' if lane == 'en' else ' lang="zh-Hans"'
            label = f"原文第 {index} 页" if lane == 'en' else f"中文论文，对应原文第 {index} 页"
            pages.append(f'<section class="paper-page{extra}" id="{prefix}paper-page-{index}"{language} aria-label="{label}" '
                         f'style="--page-width:{width};--page-height:{height}"><div class="paper-canvas">'
                         + self.children(page, 0, lane) + '</div></section>')
        require(geometry, "missing paper pages")
        unique([x[0] for x in geometry], "page label")
        unique(self.starts, "anchor starting point")
        unique(self.targets, "section target")
        require(set(self.starts) == self.ids and {row["id"] for row in self.toc} <= set(self.targets),
                f"{lane} is missing sentence or section anchors")
        mode, suffix, label = ("paper", "", "英文论文排版") if lane == "en" else ("paper-zh", "-zh", "中文论文排版")
        return geometry, f'<section class="paper-stage" id="paper-facsimile{suffix}" data-paper-view="{mode}" aria-label="{label}">' + "\n".join(pages) + '</section>'

    def render(self, sentences):
        en, en_markup = self.view("en")
        zh, zh_markup = self.view("zh")
        require(en == zh, "language views have different page geometry")
        labels = {x[0] for x in en}
        require(all(s["page"] in labels and s["endPage"] in labels for s in sentences), "sentence refers to a missing page")
        css = Path(__file__).with_name("paper-v1.css").read_text(encoding="utf8")
        return {"styles": css + "\n" + "\n".join(self.font_css),
                "markup": en_markup + zh_markup, "toc": self.toc, "pages": len(en)}

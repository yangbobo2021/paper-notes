"""Build, validate, or decode Paper Notes V1 bundles with Python's standard library."""

import argparse
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

from paper_layout import Renderer, fields, ident, integer, items, require, string, unique

OBLIGATORY = {"source.pdf", "layout.json", "sentences.json", "annotations.json"}
MIB = 1024 * 1024


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode("utf8")


def json_at(files, name):
    def pairs(values):
        unique([key for key, _ in values], f"JSON key in {name}")
        return dict(values)
    return json.loads(files[name].decode("utf8"), object_pairs_hook=pairs)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def payload_path(name):
    return name in OBLIGATORY or re.fullmatch(r"assets/[a-zA-Z0-9_-]+\.(?:png|woff2)", name)


def validate_entries(entries):
    require(len(entries) <= 2000, "too many package files")
    unique([name for name, _ in entries], "package entry")
    require(all(size <= 64 * MIB for _, size in entries) and sum(size for _, size in entries) <= 128 * MIB,
            "package exceeds supported size")
    listed = {name for name, _ in entries}
    require(OBLIGATORY | {"manifest.json"} <= listed, "package files are missing")
    require(all(name == "manifest.json" or payload_path(name) for name, _ in entries), "invalid package path")


def read_archive(path):
    with ZipFile(path) as archive:
        entries = archive.infolist()
        validate_entries([(entry.filename, entry.file_size) for entry in entries])
        require(all(entry.compress_type in (ZIP_STORED, ZIP_DEFLATED) and not entry.flag_bits & 1 for entry in entries),
                "unsupported ZIP compression or encryption")
        return {entry.filename: archive.read(entry) for entry in entries}


def check_edition(value):
    fields(value, ("format", "version", "documentId", "title", "titleZh", "files"))
    require(value["format"] == "paper-notes" and type(value["version"]) is int and value["version"] == 1,
            "unsupported paper format or version")
    for key in ("documentId", "title", "titleZh"):
        string(value[key], key)
    return value


def timestamp(value):
    require(isinstance(value, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", value),
            "expected a UTC timestamp with milliseconds")
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def validate_notes(notes, sentence_ids):
    note_ids, round_ids = [], []
    for note in items(notes):
        fields(note, ("id", "sentenceId", "body", "createdAt", "updatedAt", "rounds", "version"))
        note_ids.append(ident(note["id"]))
        require(ident(note["sentenceId"]) in sentence_ids, "annotation targets a missing sentence")
        string(note["body"], "annotation body")
        integer(note["version"], "note version")
        created, updated = timestamp(note["createdAt"]), timestamp(note["updatedAt"])
        require(updated >= created, "note update precedes creation")
        rounds = items(note["rounds"])
        previous = created
        for offset, turn in enumerate(rounds):
            fields(turn, ("id", "question", "askedAt", "answer", "answeredAt", "reviewedAt"))
            round_ids.append(ident(turn["id"]))
            string(turn["question"], "question")
            asked = timestamp(turn["askedAt"])
            require(previous <= asked <= updated, "question timestamps out of order")
            if turn["answer"] is None:
                require(turn["answeredAt"] is None and turn["reviewedAt"] is None and offset == len(rounds)-1,
                        "only the last round can be unanswered")
            else:
                string(turn["answer"], "answer")
                answered = timestamp(turn["answeredAt"])
                require(asked <= answered <= updated, "answer timestamps out of order")
                previous = answered
                if turn["reviewedAt"] is not None:
                    reviewed = timestamp(turn["reviewedAt"])
                    require(answered <= reviewed <= updated, "review timestamps out of order")
                    previous = reviewed
    unique(note_ids, "annotation ID")
    unique(round_ids, "round ID")


def validate(files):
    validate_entries([(name, len(raw)) for name, raw in files.items()])
    manifest = check_edition(json_at(files, "manifest.json"))
    require(isinstance(manifest["files"], dict) and set(manifest["files"]) == set(files) - {"manifest.json"},
            "payload and manifest file list differ")
    for name, expected in manifest["files"].items():
        require(expected == digest(files[name]), f"checksum mismatch for {name}")
    require(files["source.pdf"].startswith(b"%PDF-"), "source.pdf is not a PDF")
    sentences = items(json_at(files, "sentences.json"))
    require(sentences, "missing bilingual sentences")
    for row in sentences:
        fields(row, ("id", "en", "zh", "page", "endPage"), ("kind", "section"))
        ident(row["id"])
        string(row["en"], "English anchor text")
        string(row["zh"], "Chinese anchor text")
        require(integer(row["page"], "original page") <= integer(row["endPage"], "end page"), "reversed anchor pages")
        for key in ("kind", "section"):
            if key in row:
                string(row[key], key, False)
    sentence_ids = [row["id"] for row in sentences]
    unique(sentence_ids, "sentence in index")
    notes = json_at(files, "annotations.json")
    validate_notes(notes, set(sentence_ids))
    positions = {key: index for index, key in enumerate(sentence_ids)}
    notes = sorted(notes, key=lambda note: positions[note["sentenceId"]])
    layout = json_at(files, "layout.json")
    doc = Renderer(layout, sentences, files).render(sentences)
    return {
        "documentId": manifest["documentId"], "sourceHash": manifest["files"]["source.pdf"],
        "edition": digest(json_bytes([manifest["title"], manifest["titleZh"],
                    sorted((name, value) for name, value in manifest["files"].items() if name != "annotations.json")])),
        "document": {"title": manifest["title"], "title_zh": manifest["titleZh"],
                     "sentences": [{key: row[key] for key in ("id", "en", "zh")} for row in sentences], **doc},
        "annotations": notes,
    }


def pack(path, files):
    files = dict(files)
    manifest = json_at(files, "manifest.json")
    manifest["files"] = {name: digest(raw) for name, raw in sorted(files.items()) if name != "manifest.json"}
    files["manifest.json"] = json_bytes(manifest)
    decoded = validate(files)
    with NamedTemporaryFile(dir=path.parent, prefix=path.name+".", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        with ZipFile(tmp_path, "w", compression=ZIP_DEFLATED) as archive:
            for name, raw in sorted(files.items()):
                archive.writestr(name, raw)
        os.replace(tmp_path, path)
    finally:
        tmp_path.unlink(missing_ok=True)
    return decoded


def from_directory(directory):
    directory = directory.resolve()
    entries = sorted(path for path in directory.rglob("*") if path.is_file())
    require(all(not path.is_symlink() and not any(parent.is_symlink() for parent in path.parents if parent != directory)
                for path in entries), "package source must contain ordinary files")
    validate_entries([(path.relative_to(directory).as_posix(), path.stat().st_size) for path in entries])
    return {path.relative_to(directory).as_posix(): path.read_bytes() for path in entries}


def summary(decoded):
    return {"documentId": decoded["documentId"], "pages": decoded["document"]["pages"],
            "sentences": len(decoded["document"]["sentences"]), "annotations": len(decoded["annotations"])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("build", "validate", "decode", "replace-annotations"):
        command = commands.add_parser(name)
        command.add_argument("input", type=Path)
        if name in ("build", "replace-annotations"):
            command.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "build":
        result = pack(args.output, from_directory(args.input))
    else:
        files = read_archive(args.input)
        result = validate(files)
        if args.command == "replace-annotations":
            files["annotations.json"] = sys.stdin.buffer.read(64 * MIB + 1)
            result = pack(args.output, files)
    print(json_bytes(result if args.command == "decode" else summary(result)).decode("utf8"), end="")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError, OSError, BadZipFile, RuntimeError, NotImplementedError) as error:
        sys.exit(f"Paper package: {error}")

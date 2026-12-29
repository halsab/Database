"""Semantic validation of the optional lightweight catalogue source roster."""
import re
import unicodedata


# DerivedCoreProperties.txt Default_Ignorable_Code_Point ranges; keep the
# same definition as the producer's Unicode property and Swift scalar API.
_IGNORABLE = (
    (0x00AD, 0x00AD), (0x034F, 0x034F), (0x061C, 0x061C), (0x115F, 0x1160),
    (0x17B4, 0x17B5), (0x180B, 0x180F), (0x200B, 0x200F), (0x202A, 0x202E),
    (0x2060, 0x206F), (0x3164, 0x3164), (0xFE00, 0xFE0F), (0xFEFF, 0xFEFF),
    (0xFFA0, 0xFFA0), (0xFFF0, 0xFFF8), (0x1BCA0, 0x1BCA3),
    (0x1D173, 0x1D17A), (0xE0000, 0xE0FFF),
)


def visible(value):
    return isinstance(value, str) and any(
        not char.isspace() and unicodedata.category(char) != "Cc"
        and not any(first <= ord(char) <= last for first, last in _IGNORABLE)
        for char in value
    )


def locator(value):
    return visible(value) and not re.match(
        r"^(?:todo|tbd|draft|placeholder|unknown|укажите|нет источника|неизвестно)(?:\s|$)",
        value, re.IGNORECASE
    ) and not re.fullmatch(r"(?:source|источник)", value, re.IGNORECASE)


def validate_collections(data):
    library = data.get("library", {})
    collections = library.get("collections", [])
    if not collections:
        return
    descriptors = {work["id"]: work for work in library["works"]}
    reserved = set(descriptors)

    def visit_book(nodes):
        for node in nodes:
            reserved.add(node["id"])
            visit_book(node.get("contents", []))

    def visit_sections(sections):
        for section in sections:
            reserved.add(section["id"])
            for paragraph in section["paragraphs"]:
                reserved.add(paragraph["original"]["id"])
            visit_sections(section.get("sections", []))

    visit_book(data["book"]["content"])
    reserved.update(word["id"] for word in data["dictionary"]["content"])
    for quiz in data["test"]["content"]:
        reserved.add(quiz["id"])
        for question in quiz["questions"]:
            reserved.add(question["id"])
            for field in ("context", "prompt", "explanation"):
                reserved.update(block["id"] for block in question.get(field, []))
    for payload in data["libraryWorks"]:
        visit_sections(payload["sections"])

    owned = set()
    for collection in collections:
        assert collection["id"] not in reserved, "Duplicate collection ID"
        reserved.add(collection["id"])
        assert visible(collection["title"]) and visible(collection["author"]) and locator(collection["source"]), "Missing collection metadata"
        ready, unavailable = 0, False
        for chapter in collection["chapters"]:
            chapter_id = chapter["id"]
            assert chapter_id not in owned and visible(chapter["title"]) and locator(chapter["source"]), "Duplicate or invalid collection chapter"
            owned.add(chapter_id)
            if chapter_id in descriptors:
                assert not unavailable, "Collection chapters must form a ready prefix"
                work = descriptors[chapter_id]
                assert work["title"] == chapter["title"] and all(
                    work[key] == collection[key] for key in ("author", "kind", "level")
                ), "Collection chapter metadata mismatch"
                ready += 1
            else:
                assert chapter_id not in reserved, "Duplicate unpublished chapter ID"
                reserved.add(chapter_id)
                unavailable = True
        assert ready > 0, "Collection without ready chapters"

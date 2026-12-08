"""Экспорт итогового текста в редактируемые DOCX и PPTX без внешних зависимостей."""
import io
import re
import textwrap
from copy import deepcopy
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile

MIME = {
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}
TEMPLATE = Path(__file__).with_name("slide_template.pptx")
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"


def _xml_text(text):
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", text)


def document(title, text):
    paragraphs = []
    for line in [title, *text.splitlines()]:
        heading = re.match(r"^#{1,6}\s+(.+)", line)
        emphasis = not paragraphs or heading
        props = '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>' if emphasis else ""
        line = escape(_xml_text(heading[1] if heading else line))
        paragraphs.append(f'<w:p><w:r>{props}<w:t xml:space="preserve">{line}</w:t></w:r></w:p>')
    out = io.BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml",
                   '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-'
                   'officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   f'<Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/'
                   '2006/main"><w:body>' + "".join(paragraphs) + '<w:sectPr/></w:body></w:document>')
    return out.getvalue()


def _slides(title, text):
    heading, lines = title, []
    explicit = False
    for line in _xml_text(text).splitlines():
        match = re.match(r"^#{1,6}\s+(.+)", line.strip())
        if match:
            if explicit or lines:
                yield heading, lines
            heading, lines, explicit = match[1], [], True
        elif line.strip():
            line = re.sub(r"^[-*]\s+", "• ", line.strip())
            for part in textwrap.wrap(line, width=78, break_on_hyphens=False):
                if len(lines) == 7:
                    yield heading, lines
                    lines = []
                lines.append(part)
    if explicit or lines:
        yield heading, lines


def _render_slide(template, title, lines):
    slide = ET.fromstring(template)
    title_box, body = slide.iter(P + "txBody")
    title_box.find(".//" + A + "t").text = _xml_text(title)
    paragraph = body.find(A + "p")
    body.remove(paragraph)
    for line in lines or [""]:
        item = deepcopy(paragraph)
        item.find(".//" + A + "t").text = line
        body.append(item)
    return ET.tostring(slide, encoding="utf-8")


def presentation(title, text):
    slides = list(_slides(title, text))
    if not slides:
        raise ValueError("Добавьте заголовок или текст слайда")
    if len(slides) > 250:
        raise ValueError("Разделите материал на презентации по 250 слайдов или меньше")
    with ZipFile(TEMPLATE) as template:
        parts = {p: template.read(p) for p in template.namelist() if not p.endswith("/")}
    pres = ET.fromstring(parts["ppt/presentation.xml"])
    ids = pres.find(P + "sldIdLst")
    rel_path = "ppt/_rels/presentation.xml.rels"
    rels = ET.fromstring(parts[rel_path])
    types = ET.fromstring(parts["[Content_Types].xml"])
    slide_template = parts["ppt/slides/slide1.xml"]
    for i, (heading, lines) in enumerate(slides, 1):
        slide = f"slides/slide{i}.xml"
        parts["ppt/" + slide] = _render_slide(slide_template, heading, lines)
        if i == 1:
            continue
        # Дополнительным слайдам нужен только исходный макет, без заметок шаблона.
        slide_rels = ET.fromstring(parts["ppt/slides/_rels/slide1.xml.rels"])
        for r in list(slide_rels):
            if r.get("Type").endswith("/notesSlide"):
                slide_rels.remove(r)
        parts[f"ppt/slides/_rels/slide{i}.xml.rels"] = ET.tostring(slide_rels)
        rid = f"slide{i}"
        ET.SubElement(ids, P + "sldId", {"id": str(255 + i), "{" + REL + "}id": rid})
        ET.SubElement(rels, rels[0].tag, Id=rid, Type=REL + "/slide", Target=slide)
        ET.SubElement(types, types.tag.replace("}Types", "}Override"), PartName="/ppt/" + slide,
                      ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml")
    parts["ppt/presentation.xml"] = ET.tostring(pres)
    parts[rel_path] = ET.tostring(rels)
    parts["[Content_Types].xml"] = ET.tostring(types)
    # Не переносим из шаблона сведения о количестве и названиях слайдов.
    props = ET.fromstring(parts["docProps/app.xml"])
    for elem in list(props):
        if elem.tag.endswith(("}HeadingPairs", "}TitlesOfParts")):
            props.remove(elem)
        elif elem.tag.endswith("}Slides"):
            elem.text = str(len(slides))
    parts["docProps/app.xml"] = ET.tostring(props)
    out = io.BytesIO()
    with ZipFile(out, "w", ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)
    return out.getvalue()

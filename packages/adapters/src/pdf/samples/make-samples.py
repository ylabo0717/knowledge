"""中身の読み取りのテスト（../document.test.ts）で使う Office ファイルの見本を作る。

中身を変えるときは、このファイルを直してから、このフォルダーで次のように作り直してコミットする。
    pip install python-docx python-pptx
    python make-samples.py
"""

import re
import zipfile

import docx
import pptx
from docx.enum.text import WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from pptx.util import Inches


def add_link(paragraph, url, runs):
    """段落に、文字を何度かに分けて書いた（書式を途中で変えるとこうなる）リンクを足す"""
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), paragraph.part.relate_to(url, docx.opc.constants.RELATIONSHIP_TYPE.HYPERLINK, True))
    for text in runs:
        run = OxmlElement("w:r")
        body = OxmlElement("w:t")
        body.text = text
        run.append(body)
        link.append(run)
    paragraph._p.append(link)


def add_footnotes(path, notes):
    """本文の {{注N}} を、N 番目の文字の脚注への参照に替える（python-docx は脚注を書けない）"""
    with zipfile.ZipFile(path) as z:
        parts = {name: z.read(name) for name in z.namelist()}
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    office = "application/vnd.openxmlformats-officedocument.wordprocessingml"
    body = parts["word/document.xml"].decode()
    body = re.sub(r"\{\{注(\d)\}\}</w:t>", r'</w:t><w:footnoteReference w:id="\1"/>', body)
    parts["word/document.xml"] = body.encode()
    parts["word/footnotes.xml"] = (
        f'<w:footnotes xmlns:w="{w}">'
        + "".join(f'<w:footnote w:id="{i}"><w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:footnote>' for i, t in enumerate(notes, 1))
        + "</w:footnotes>"
    ).encode()
    rels = "word/_rels/document.xml.rels"
    parts[rels] = parts[rels].replace(
        b"</Relationships>",
        b'<Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes"'
        b' Target="footnotes.xml"/></Relationships>',
    )
    types = "[Content_Types].xml"
    parts[types] = parts[types].replace(
        b"</Types>", f'<Override PartName="/word/footnotes.xml" ContentType="{office}.footnotes+xml"/></Types>'.encode()
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)


def make_docx():
    d = docx.Document()
    d.sections[0].header.paragraphs[0].text = "ヘッダーの文字"
    d.add_heading("経費精算システム 運用手順書", 0)
    d.add_heading("1. 月次締め処理", 1)
    p = d.add_paragraph("毎月第3営業日の")
    p.add_run("18時").bold = True
    p.add_run("までに、")
    p.add_run("ERR_42 [重要]").add_break(WD_BREAK.LINE)
    p.add_run("を確かめる。{{注1}}")
    add_link(d.add_paragraph("詳しくは"), "https://example.com/manual", ["経費の", "手引き"])
    d.add_heading("1.1 差し戻しの扱い", 2)
    t = d.add_table(4, 3)
    rows = [["区分", "上限額", "承認者"], ["交通費", "30,000円{{注2}}", "課長"], ["宿泊費", "a|b", "部長\n（代理）"], ["", "", ""]]
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            t.cell(r, c).text = text
    merged = t.cell(3, 0).merge(t.cell(3, 2))
    merged.text = "結合した備考"
    d.save("manual.docx")
    add_footnotes("manual.docx", ["本文の脚注", "表の中の脚注"])


def make_pptx():
    p = pptx.Presentation()
    s = p.slides.add_slide(p.slide_layouts[1])
    s.shapes.title.text = "新しい勤怠システムの移行計画"
    s.placeholders[1].text = "4月に全社へ展開\n先行部署は2月から"
    shape = s.shapes.add_shape(pptx.enum.shapes.MSO_SHAPE.ROUNDED_RECTANGLE, Inches(1), Inches(5), Inches(3), Inches(1))
    shape.text_frame.text = "図の中の文字：旧システムは3月末で停止"
    group = s.shapes.add_group_shape()
    box = group.shapes.add_textbox(Inches(5), Inches(5), Inches(3), Inches(1))
    box.text_frame.text = "まとめた図の中の文字"
    s.notes_slide.notes_text_frame.text = "発表者ノート：情シスの確認が必要"
    s = p.slides.add_slide(p.slide_layouts[5])
    s.shapes.title.text = "費用"
    t = s.shapes.add_table(2, 2, Inches(1), Inches(2), Inches(5), Inches(1)).table
    for r, row in enumerate([["項目", "金額"], ["ライセンス", "120万円"]]):
        for c, text in enumerate(row):
            t.cell(r, c).text = text
    p.save("plan.pptx")


make_docx()
make_pptx()

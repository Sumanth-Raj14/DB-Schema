"""
Regenerate test/fixtures/sample.xlsx.

Written in Python on purpose. The fixture exists to test src/utils/xlsxRead.js,
and a fixture produced by that same code would only prove the reader agrees with
itself. Python's `zipfile` is an entirely independent ZIP implementation, so a
file it writes is real evidence.

The content is chosen to exercise what actually breaks readers:
  - a shared-string table (t="s" holds an INDEX, not the text)
  - a string split into <r> formatting runs
  - an inline string (t="inlineStr")
  - a boolean and a formula with a cached value
  - a row that OMITS a blank cell, so positions must come from r="C3"
  - one STORED and four DEFLATED entries in the same archive
  - an ampersand and a non-ASCII character, to catch entity handling

Run:  python scripts/make-xlsx-fixture.py
"""
import os
import zipfile

CONTENT_TYPES = '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="xml" ContentType="application/xml"/>
</Types>'''

WORKBOOK = '''<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheets><sheet name="People" sheetId="1" r:id="rId1"/><sheet name="Totals" sheetId="2" r:id="rId2"/></sheets>
</workbook>'''

SHARED = '''<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="6" uniqueCount="6">
<si><t>name</t></si>
<si><t>qty</t></si>
<si><t>note</t></si>
<si><t>R&amp;D caf\u00e9</t></si>
<si><r><t>mixed</t></r><r><t> runs</t></r></si>
<si><t>Ada</t></si>
</sst>'''

SHEET1 = '''<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
<row r="2"><c r="A2" t="s"><v>5</v></c><c r="B2"><v>42</v></c><c r="C2" t="s"><v>3</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t>Grace</t></is></c><c r="C3" t="s"><v>4</v></c></row>
<row r="4"><c r="A4" t="b"><v>1</v></c><c r="B4"><f>1+1</f><v>2</v></c><c r="C4" t="str"><v>calc</v></c></row>
</sheetData></worksheet>'''

SHEET2 = '''<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData><row r="1"><c r="A1"><v>99</v></c></row></sheetData></worksheet>'''

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.join(here, 'test', 'fixtures', 'sample.xlsx')
os.makedirs(os.path.dirname(out), exist_ok=True)

with zipfile.ZipFile(out, 'w') as z:
    z.writestr('[Content_Types].xml', CONTENT_TYPES, zipfile.ZIP_STORED)
    z.writestr('xl/workbook.xml', WORKBOOK, zipfile.ZIP_DEFLATED)
    z.writestr('xl/sharedStrings.xml', SHARED, zipfile.ZIP_DEFLATED)
    z.writestr('xl/worksheets/sheet1.xml', SHEET1, zipfile.ZIP_DEFLATED)
    z.writestr('xl/worksheets/sheet2.xml', SHEET2, zipfile.ZIP_DEFLATED)

print('wrote', out, os.path.getsize(out), 'bytes')

"""Makes the books the tests use, in the current folder. Needs reportlab and pypdf."""
import zipfile
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
import pypdf
c=canvas.Canvas('manual.pdf',pagesize=A4); c.setTitle('Tablet Manual'); c.setAuthor('A. Writer')
for i in range(1,13):
    c.bookmarkPage(f'p{i}'); c.addOutlineEntry(f'Part {i}',f'p{i}',0)
    c.setFont('Helvetica-Bold',30); c.drawString(70,750,f'Page {i}'); c.setFont('Times-Roman',13)
    for l in range(45): c.drawString(70,710-l*14,f'Line {l} of the test page, long enough to look like body text for reading.')
    c.showPage()
c.save()
w=pypdf.PdfWriter(clone_from='manual.pdf'); w.encrypt('letmein'); w.write('locked.pdf')
def epub(name,title,extra={},evil=''):
    z=zipfile.ZipFile(name,'w'); z.writestr('mimetype','application/epub+zip')
    z.writestr('META-INF/container.xml','<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    n=5
    z.writestr('c.opf',f'<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">{name}</dc:identifier><dc:title>{title}</dc:title><dc:creator>Jane Tester</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'+''.join(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>' for i in range(1,n+1))+'</manifest><spine>'+''.join(f'<itemref idref="c{i}"/>' for i in range(1,n+1))+'</spine></package>')
    z.writestr('nav.xhtml','<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>'+''.join(f'<li><a href="c{i}.xhtml">Chapter {i}</a></li>' for i in range(1,n+1))+'</ol></nav></body></html>')
    for i in range(1,n+1):
        z.writestr(f'c{i}.xhtml',f'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body><h1>Chapter {i}</h1>{evil}'+''.join(f'<p>Paragraph {p} of chapter {i}. The harbour was quiet that morning, and the boats sat low in the water while the gulls argued over nothing in particular along the wall.</p>' for p in range(60))+'</body></html>')
    for k,v in extra.items(): z.writestr(k,v)
epub('novel.epub','The Quiet Harbour')
epub('evil.epub','Evil Book',evil='<script>top.PWNED=1;fetch("https://evil.example/x")</script><img src="https://evil.example/track.png" onerror="top.PWNED=2"/><p><a href="https://example.com/page">web link</a> <a href="javascript:top.PWNED=3">js</a></p>')
epub('drm.epub','Shop Book',{'META-INF/rights.xml':'<r/>'})
open('junk.pdf','w').write('hello')

epub('search.epub','Search Book',evil='<p>Un <i>Ca</i>fé très calme. It’s the caf\u00adeteria.</p>')
# a scanned pdf
c=canvas.Canvas('scan.pdf',pagesize=A4)
for i in range(3): c.rect(50,50,400,600,fill=1); c.showPage()
c.save()

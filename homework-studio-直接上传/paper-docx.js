/* Offline, uncompressed OPC ZIP with editable WordprocessingML paragraphs. */
'use strict';
const PaperDocx=(()=>{
 const mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
 const xml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
 const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
 const r='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 const a='http://schemas.openxmlformats.org/drawingml/2006/main';
 const wp='http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
 const pic='http://schemas.openxmlformats.org/drawingml/2006/picture';
 const encode=new TextEncoder();
 const escape=text=>String(text??'').replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
 const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let bit=0;bit<8;bit++)i=(i>>>1)^((i&1)?0xedb88320:0);return i});
 function zip(entries){
  const chunks=[],central=[];let offset=0, directorySize=0;
  const header=size=>{const bytes=new Uint8Array(size),v=new DataView(bytes.buffer);return [bytes,(at,value)=>v.setUint16(at,value,true),(at,value)=>v.setUint32(at,value,true)]};
  for(const [path,raw] of entries){
   const name=encode.encode(path),data=typeof raw==='string'?encode.encode(raw):raw;
   let crc=0xffffffff;for(const byte of data)crc=(crc>>>8)^crcTable[(crc^byte)&255];crc^=0xffffffff;
   const [local,l16,l32]=header(30);l32(0,0x04034b50);l16(4,20);l16(6,0x800);l16(12,33);l32(14,crc);l32(18,data.length);l32(22,data.length);l16(26,name.length);
   const [dir,d16,d32]=header(46);d32(0,0x02014b50);d16(4,20);d16(6,20);d16(8,0x800);d16(14,33);d32(16,crc);d32(20,data.length);d32(24,data.length);d16(28,name.length);d32(42,offset);
   chunks.push(local,name,data);central.push(dir,name);offset+=local.length+name.length+data.length;directorySize+=dir.length+name.length;
  }
  const [end,e16,e32]=header(22);e32(0,0x06054b50);e16(8,entries.length);e16(10,entries.length);e32(12,directorySize);e32(16,offset);
  return new Blob([...chunks,...central,end],{type:mime});
 }
 const run=(text,size=22,bold=false)=>`<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体"/>${bold?'<w:b/>':''}<w:sz w:val="${size}"/></w:rPr><w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
 const paragraph=(content='',{align='left',after=100,keep=false,border=false}={})=>`<w:p><w:pPr>${keep?'<w:keepNext/>':''}${border?'<w:pBdr><w:bottom w:val="single" w:sz="4" w:color="BBBBBB"/></w:pBdr>':''}<w:spacing w:after="${after}"/><w:jc w:val="${align}"/></w:pPr>${content}</w:p>`;
 const textParas=(text,opts={})=>String(text??'').split(/\r\n?|\n/).map(line=>paragraph(run(line),opts)).join('');
 const types=xml+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>';
 const rels=items=>`${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id,type,path])=>`<Relationship Id="${id}" Type="${r}/${type}" Target="${path}"/>`).join('')}</Relationships>`;
 async function drawing(src,id){
  const image=new Image();image.src=src;await image.decode();
  const width=image.naturalWidth,height=image.naturalHeight,scale=Math.min(1,590/width,375/height);
  const x=Math.round(width*scale*9525),y=Math.round(height*scale*9525),rid=`img${id}`;
  const payload=Uint8Array.from(atob(src.slice(src.indexOf(',')+1)),c=>c.charCodeAt(0));
  const content=`<w:r><w:drawing><wp:inline><wp:extent cx="${x}" cy="${y}"/><wp:docPr id="${id}" name="题目附图 ${id}"/><a:graphic><a:graphicData uri="${pic}"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="image${id}.jpg"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${x}" cy="${y}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  return {payload,content,rid};
 }
 async function create(paper){
  const files=[],links=[['footer','footer','footer1.xml']],middle={align:'center',keep:true};
  const numbered=paper.questions.filter(q=>!q.free),total=numbered.length&&numbered.every(q=>q.score!==null)&&paper.questions.every(q=>!q.free||q.score===null)?numbered.reduce((n,q)=>n+q.score,0):null;
  const meta=[numbered.length?`共 ${numbered.length} 题`:'',paper.minutes?`建议用时 ${paper.minutes} 分钟`:'',total===null?'':`满分 ${total} 分`].filter(Boolean).join('　');
  let body=paragraph(run('七年级 · 数学',20),middle)+paragraph(run(paper.title,36,true),middle)+(meta?paragraph(run(meta),middle):'')+paragraph(run('班级 __________　姓名 __________　学号 __________'),{...middle,after:180})+textParas(paper.notes,{after:120});
  let number=0,id=0;
  for(const q of paper.questions){
   const prefix=q.free?'':`${++number}．`;
   body+=textParas(prefix+q.prompt+(q.score===null?'':`（${q.score} 分）`));
   if(q.image){
    const img=await drawing(q.image,++id),path=`media/image${id}.jpg`;
    files.push([`word/${path}`,img.payload]);links.push([img.rid,'image',path]);body+=paragraph(img.content);
   }
   for(let i=0;i<q.lines;i++)body+=paragraph(run('　'),{border:true,after:220});
  }
  const footer=`${xml}<w:ftr xmlns:w="${w}">${paragraph(run('第 ')+ '<w:fldSimple w:instr=" PAGE ">'+run('1')+'</w:fldSimple>'+run(' 页'),{align:'center'})}</w:ftr>`;
  const doc=`${xml}<w:document xmlns:w="${w}" xmlns:r="${r}" xmlns:a="${a}" xmlns:wp="${wp}" xmlns:pic="${pic}"><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="794" w:right="850" w:bottom="794" w:left="850" w:header="360" w:footer="380" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zip([['[Content_Types].xml',types],['_rels/.rels',rels([['document','officeDocument','word/document.xml']])],['word/document.xml',doc],['word/_rels/document.xml.rels',rels(links)],['word/footer1.xml',footer],...files]);
 }
 async function download(paper){
  const blob=await create(paper),url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=StudentPaper.filename(paper.title).replace(/\.html$/,'.docx');document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
 }
 return Object.freeze({create,download});
})();

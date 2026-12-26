const P = () => PDFLib, N = s => PDFLib.PDFName.of(s);
const mul=(a,b)=>[a[0]*b[0]+a[1]*b[2],a[0]*b[1]+a[1]*b[3],a[2]*b[0]+a[3]*b[2],a[2]*b[1]+a[3]*b[3],a[4]*b[0]+a[5]*b[2]+b[4],a[4]*b[1]+a[5]*b[3]+b[5]];
const f=n=>+n.toFixed(2);
const hash=s=>{let h=5381;for(const c of s)h=(h*33^c.charCodeAt(0))>>>0;return h.toString(36)};
const nums=a=>a?a.asArray().map(x=>x.asNumber()):null;
const hex=c=>"#"+c.map(v=>Math.round(v*255).toString(16).padStart(2,"0")).join("");
const rgb=h=>[1,3,5].map(i=>parseInt((h||"#000000").slice(i,i+2),16)/255);
const text=s=>new TextDecoder("latin1").decode(P().decodePDFRawStream(s).decode());

// Form chỉ gồm lệnh vẽ đường + tô màu = một nét Pencil đã gộp vào trang
function stroke(src, ctm){
  let st=[],d="",color="#000000",m=ctm,stack=[];
  const pt=(x,y)=>f(x*m[0]+y*m[2]+m[4])+" "+f(x*m[1]+y*m[3]+m[5]);
  for(const t of src.trim().split(/\s+/)){
    if(!isNaN(t)){st.push(+t);continue}
    if(t==="m")d+="M"+pt(...st); else if(t==="l")d+="L"+pt(...st);
    else if(t==="c")d+="C"+pt(st[0],st[1])+" "+pt(st[2],st[3])+" "+pt(st[4],st[5]);
    else if(t==="h")d+="Z"; else if(t==="rg")color=hex(st); else if(t==="g")color=hex([st[0],st[0],st[0]]);
    else if(t==="q")stack.push(m); else if(t==="Q")m=stack.pop()||ctm; else if(t==="cm")m=mul(st,m);
    else if(!["f","f*","F","RG","G","w","J","j","M","n","gs","/GS0"].includes(t))return null;
    st=[];
  }
  return d?{d,color}:null;
}
function walk(src,res,ctm,out,depth){
  const xo=res&&res.lookup(N("XObject")); if(!xo||depth>4)return;
  let m=ctm,stack=[],st=[];
  for(const t of src.split(/\s+/)){
    if(t==="q")stack.push(m); else if(t==="Q")m=stack.pop()||ctm; else if(t==="cm")m=mul(st.slice(-6).map(Number),m);
    else if(t==="Do"){
      const o=xo.lookup(N(st[st.length-1].slice(1)));
      if(o&&String(o.dict.get(N("Subtype")))==="/Form"){
        const mm=mul(nums(o.dict.lookup(N("Matrix")))||[1,0,0,1,0,0],m), s=text(o), k=stroke(s,mm);
        if(k)out.push(k); else walk(s,o.dict.lookup(N("Resources")),mm,out,depth+1);
      }
    }
    st.push(t); if(st.length>8)st.shift();
  }
}
function extract(doc){
  const out=[];
  doc.getPages().forEach((page,i)=>{
    const n=i+1, c=page.node.Contents(), found=[];
    if(c){const list=c.asArray?c.asArray().map(r=>doc.context.lookup(r)):[c];
      walk(list.map(text).join("\n"),page.node.Resources(),[1,0,0,1,0,0],found,0);}
    found.forEach(k=>out.push({id:"fx_"+n+"_"+hash(k.d),page:n,mode:"ink",color:k.color,paths:[k.d]}));
    (page.node.Annots()?.asArray()||[]).forEach(ref=>{
      const a=doc.context.lookup(ref), type=String(a.get(N("Subtype"))).slice(1), r=nums(a.lookup(N("Rect")));
      const str=k=>a.lookup(N(k))?.decodeText?.()||"", col=nums(a.lookup(N("C")));
      const id=str("NM")||"p_"+n+"_"+hash(type+r.map(f)+str("Contents"));
      const rec={id,page:n};
      if(type==="Highlight"||type==="Underline"){
        const q=nums(a.lookup(N("QuadPoints")))||[], quads=[];
        for(let j=0;j<q.length;j+=8){const x=[q[j],q[j+2],q[j+4],q[j+6]],y=[q[j+1],q[j+3],q[j+5],q[j+7]];quads.push([Math.min(...x),Math.min(...y),Math.max(...x),Math.max(...y)])}
        Object.assign(rec,{mode:type.toLowerCase(),quads,color:col?.length===3?hex(col):"#F7E27A"});
      }else if(type==="FreeText"){
        const da=str("DA"), s=da.match(/([\d.]+) Tf/), k=da.match(/([\d.]+) ([\d.]+) ([\d.]+) rg/);
        Object.assign(rec,{mode:"text",x:r[0],y:r[3],w:180,fontSize:s?+s[1]:12,color:k?hex(k.slice(1).map(Number)):"#000000",text:str("Contents")});
      }else if(type==="Ink"){
        const paths=a.lookup(N("InkList")).asArray().map(l=>{const p=nums(doc.context.lookup(l));let d="M"+p[0]+" "+p[1];for(let j=0;j<p.length;j+=2)d+="L"+p[j]+" "+p[j+1];return d});
        Object.assign(rec,{mode:"ink",paths,color:col?.length===3?hex(col):"#000000",width:a.lookup(N("BS"))?.lookup(N("W"))?.asNumber()||1});
      }else return;
      out.push(rec);
    });
  });
  return out;
}
async function apply(doc,items){
  const known=new Map(extract(doc).map(r=>[r.id,r])), ctx=doc.context; let count=0;
  for(const r of items){
    if(r.id.startsWith("fx_")||!doc.getPages()[r.page-1])continue; // nét gộp đã nằm sẵn trong B
    const page=doc.getPages()[r.page-1], c=rgb(r.color), cs=c.join(" ");
    let rect,ops="",res={},extra={},type;
    if(r.mode==="highlight"||r.mode==="underline"){
      const q=r.quads; rect=[Math.min(...q.map(a=>a[0])),Math.min(...q.map(a=>a[1])),Math.max(...q.map(a=>a[2])),Math.max(...q.map(a=>a[3]))];
      const hl=r.mode==="highlight"; type=hl?"Highlight":"Underline";
      extra={QuadPoints:q.flatMap(([a,b,x,y])=>[a,y,x,y,a,b,x,b])};
      ops=(hl?"/G gs ":"")+cs+" rg "+q.map(([a,b,x,y])=>`${a} ${b} ${x-a} ${hl?y-b:1} re f`).join(" ");
      if(hl)res={ExtGState:{G:{BM:"Multiply"}}};
    }else if(r.mode==="text"){
      // vẽ chữ ra ảnh để giữ được tiếng Việt / tiếng Nhật
      const size=r.fontSize||14, cv=document.createElement("canvas"), g=cv.getContext("2d"), font=`${size*4}px sans-serif`, lines=(r.text||"").split("\n");
      g.font=font; cv.width=Math.ceil(Math.max(...lines.map(l=>g.measureText(l).width)))+8; cv.height=Math.ceil(lines.length*size*4.8);
      g.font=font; g.fillStyle=r.color; g.textBaseline="top"; lines.forEach((l,i)=>g.fillText(l,0,i*size*4.8));
      const img=await doc.embedPng(cv.toDataURL()); await img.embed();
      const w=cv.width/4,h=cv.height/4; rect=[r.x,r.y-h,r.x+w,r.y]; type="FreeText";
      ops=`q ${w} 0 0 ${h} ${r.x} ${r.y-h} cm /I Do Q`; res={XObject:{I:img.ref}};
      extra={DA:P().PDFString.of(`/Helv ${size} Tf ${cs} rg`),Contents:P().PDFHexString.fromText(r.text||"")};
    }else if(r.mode==="ink"){
      const lists=[], xs=[],ys=[];
      (r.paths||[]).forEach(d=>{const list=[];for(const [,cmd,a] of d.matchAll(/([MLCZ])([^MLCZ]*)/g)){const v=a.trim().split(/\s+/).map(Number);
        if(cmd==="Z"){ops+="h ";continue}
        for(let j=0;j<v.length;j+=2){xs.push(v[j]);ys.push(v[j+1])}
        list.push(...v.slice(-2)); ops+=v.join(" ")+" "+cmd.toLowerCase()+" "}lists.push(list)});
      const w=r.width||1; rect=[Math.min(...xs)-w,Math.min(...ys)-w,Math.max(...xs)+w,Math.max(...ys)+w]; type="Ink";
      ops=`${cs} RG ${cs} rg ${w} w 1 J 1 j ${ops}${r.width?"S":"f"}`; extra={InkList:lists,BS:{W:w}};
    }else continue;
    // bỏ bản cũ cùng id rồi thêm lại
    const annots=page.node.Annots();
    if(annots)for(let j=annots.size()-1;j>=0;j--){const a=ctx.lookup(annots.get(j)), rc=nums(a.lookup(N("Rect")));
      const t=String(a.get(N("Subtype"))).slice(1), nm=a.lookup(N("NM"))?.decodeText?.();
      if((nm||"p_"+r.page+"_"+hash(t+rc.map(f)+(a.lookup(N("Contents"))?.decodeText?.()||"")))===r.id)annots.remove(j)}
    const ap=ctx.register(ctx.flateStream(ops,{Type:"XObject",Subtype:"Form",BBox:rect,Resources:ctx.obj(res)}));
    page.node.addAnnot(ctx.register(ctx.obj({Type:"Annot",Subtype:type,Rect:rect,F:4,C:c,NM:P().PDFHexString.fromText(r.id),AP:{N:ap},...extra})));
    count++;
  }
  return count;
}
// Khung nội dung của trang = vùng bao các ảnh scan; không có ảnh thì lấy khung trang
function contentBox(doc,i){
  const page=doc.getPages()[i], pts=[];
  function go(src,res,ctm,depth){
    const xo=res&&res.lookup(N("XObject")); if(!xo||depth>4)return;
    let m=ctm,stack=[],st=[];
    for(const t of src.split(/\s+/)){
      if(t==="q")stack.push(m); else if(t==="Q")m=stack.pop()||ctm; else if(t==="cm")m=mul(st.slice(-6).map(Number),m);
      else if(t==="Do"){
        const o=xo.lookup(N(st[st.length-1].slice(1))), sub=o&&String(o.dict.get(N("Subtype")));
        if(sub==="/Image")[[0,0],[1,1],[0,1],[1,0]].forEach(([x,y])=>pts.push([x*m[0]+y*m[2]+m[4],x*m[1]+y*m[3]+m[5]]));
        else if(sub==="/Form")go(text(o),o.dict.lookup(N("Resources")),mul(nums(o.dict.lookup(N("Matrix")))||[1,0,0,1,0,0],m),depth+1);
      }
      st.push(t); if(st.length>8)st.shift();
    }
  }
  const c=page.node.Contents();
  if(c){const list=c.asArray?c.asArray().map(r=>doc.context.lookup(r)):[c];go(list.map(text).join("\n"),page.node.Resources(),[1,0,0,1,0,0],0)}
  if(!pts.length){const b=page.getCropBox();return{img:false,x:b.x,y:b.y,w:b.width,h:b.height}}
  const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]),x=Math.min(...xs),y=Math.min(...ys);
  return{img:true,x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
}
// Đổi tọa độ các note từ khung của file "from" sang khung của file "to"
function remap(items,from,to){
  return items.map(r=>{
    const i=r.page-1; if(!from.getPages()[i]||!to.getPages()[i])return r;
    const a=contentBox(from,i), b=contentBox(to,i), sx=b.w/a.w, sy=b.h/a.h;
    if(a.img!==b.img||Math.abs(sx/sy-1)>0.02)throw new Error(`Trang ${r.page}: hai file không khớp bố cục, không quy đổi được`);
    const X=v=>f(b.x+(v-a.x)*sx), Y=v=>f(b.y+(v-a.y)*sy), o={...r};
    if(r.quads)o.quads=r.quads.map(q=>[X(q[0]),Y(q[1]),X(q[2]),Y(q[3])]);
    if(r.mode==="text"){o.x=X(r.x);o.y=Y(r.y);o.w=f((r.w||180)*sx);o.fontSize=f((r.fontSize||14)*sx)}
    if(r.paths)o.paths=r.paths.map(d=>d.replace(/(-?[\d.]+) (-?[\d.]+)/g,(_,x,y)=>X(+x)+" "+Y(+y)));
    if(r.width)o.width=f(r.width*sx);
    return o;
  });
}
if(typeof module!=="undefined")module.exports={extract,apply,remap};

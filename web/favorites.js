(() => {
  "use strict";
  const {t} = window.atlasLocale;
  const fallback = t("想去的地方","Wishlist");
  const byId = window.atlasSavedPlaces.byId;
  let model, dialog, folder = "", search = "";
  const defaults = [fallback,t("咖啡馆","Cafés"),t("餐厅","Restaurants"),t("摄影机位","Photo spots"),t("酒店","Hotels")];
  function node(parent, tag, text, cls) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  function button(parent,label,action,cls) {
    const b = node(parent,"button",label,cls);
    b.type = "button"; b.onclick = action;
    return b;
  }
  function start(options) {
    model = options;
    dialog = node(document.body,"dialog","","af-dialog");
    dialog.setAttribute("aria-labelledby","af-heading");
  }
  function header(title) {
    dialog.replaceChildren();
    const head = node(dialog,"header");
    node(head,"h2",title).id = "af-heading";
    button(head,t("关闭","Close"),()=>dialog.close());
    if (!dialog.open) dialog.showModal();
  }
  function clean(items) {
    if (!Array.isArray(items)) return [];
    const result = new Map();
    for (const item of items) {
      if (!item || !byId.has(item.id)) continue;
      const str = (k,n) => typeof item[k] === "string" ? item[k].trim().slice(0,n) : "";
      const link = str("link",1024), photo = str("photo",42000);
      result.set(item.id, {id:item.id,folder:str("folder",40) || fallback,icon:str("icon",8) || "♥",
        color:/^#[a-f0-9]{6}$/i.test(item.color) ? item.color : "#24614f",
        priority:[1,2,3,4,5].includes(item.priority) ? item.priority : 3,
        tags:str("tags",120),note:str("note",500),link:/^https?:\/\//i.test(link) ? link : "",
        photo:/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(photo) ? photo : ""});
    }
    return [...result.values()];
  }
  function edit(id,back=false) {
    const place = byId.get(id);
    if (!place) return;
    const all = model.list(), old = all.find(f=>f.id===id);
    header(old ? t("编辑收藏","Edit favorite") : t("收藏地点","Save place"));
    node(dialog,"h3",place.name);
    const form = node(dialog,"form");
    function field(key,label,max,initial,type="text") {
      const wrap = node(form,"label",label);
      const input = node(wrap,type==="textarea" ? "textarea" : "input");
      if (type!=="textarea") input.type=type;
      input.maxLength=max;
      input.value=old?.[key] ?? initial;
      return input;
    }
    const group = field("folder",t("收藏夹 · 输入新名称即可创建","Folder · type to create"),40,folder || fallback);
    group.setAttribute("list","af-folders");
    const suggestions=node(form,"datalist"); suggestions.id="af-folders";
    for(const name of new Set([...defaults,...all.map(f=>f.folder)])) node(suggestions,"option").value=name;
    const opts = node(form,"div","","af-row");
    const icon=field("icon",t("图标","Icon"),8,"♥"), color=field("color",t("颜色","Color"),7,"#24614f","color");
    const priority=field("priority",t("想去程度 1–5","Interest 1–5"),1,"3","number");
    priority.min=1;priority.max=5;priority.required=true;
    opts.append(icon.parentElement,color.parentElement,priority.parentElement);
    const tags=field("tags",t("标签","Tags"),120,""), note=field("note",t("私人备注","Private notes"),500,"","textarea");
    const link=field("link",t("参考链接","Reference link"),1024,"","url");
    link.placeholder="https://"; link.pattern="https?://.+";
    const file = node(node(form,"label",t("参考图片 · 保存小图","Reference image · thumbnail")),"input");
    file.type="file"; file.accept="image/jpeg,image/png,image/webp";
    let photo=old?.photo || "";
    const image=node(form,"img","","af-photo"); image.alt=t("参考图","Reference");
    const remove=button(form,t("移除图片","Remove image"),()=>{photo="";file.value="";showPhoto();});
    function showPhoto() { image.hidden=remove.hidden=!photo; if(photo)image.src=photo; }
    showPhoto();
    const feedback=node(form,"p");feedback.setAttribute("role","status");
    const tools=node(form,"footer");
    const done=()=>back ? open() : dialog.close();
    if(old)button(tools,t("取消收藏","Remove favorite"),()=>{model.change(all.filter(f=>f.id!==id));done();},"af-remove");
    button(tools,t("取消","Cancel"),done);
    const save=node(tools,"button",t("保存收藏","Save favorite"),"af-primary"); save.type="submit";
    file.onchange=async()=>{
      const source=file.files[0]; if(!source)return;
      save.disabled=true; feedback.textContent="";
      try {
        if(source.size>15000000)throw Error();
        const bitmap=await createImageBitmap(source);
        const canvas=document.createElement("canvas");
        const scale=Math.min(1,240/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height); bitmap.close();
        const next=canvas.toDataURL("image/jpeg",.66);
        if(next.length>42000)throw Error();
        photo=next; showPhoto();
      } catch { feedback.textContent=t("请换一张较小的 JPG 或 PNG 图片。","Choose a smaller JPG or PNG."); }
      finally { save.disabled=false; }
    };
    form.onsubmit=e=>{
      e.preventDefault(); if(save.disabled)return;
      const next=clean([{id,folder:group.value,icon:icon.value,color:color.value,priority:Number(priority.value),
        tags:tags.value,note:note.value,link:link.value,photo},...all.filter(f=>f.id!==id)]);
      if(new Blob([JSON.stringify(next)]).size>450*1024) {
        feedback.textContent=t("收藏空间不足，请移除部分参考图。","Favorites are full. Remove some thumbnails.");return;
      }
      model.change(next);
      if(back)folder=next[0].folder;
      done();
    };
  }
  function open() {
    const all=model.list();
    header(t("收藏夹","Favorites")+" · "+all.length);
    const filters=node(dialog,"div","","af-filters");
    const select=node(filters,"select");select.setAttribute("aria-label",t("选择收藏夹","Choose folder"));
    node(select,"option",t("全部收藏","All favorites")).value="";
    for (const name of new Set(all.map(f=>f.folder))) node(select,"option",name).value=name;
    select.value=folder; if(select.selectedIndex<0)select.selectedIndex=0;
    folder=select.value;
    const input=node(filters,"input"); input.placeholder=t("搜索地点、标签、备注","Search places, tags and notes");input.value=search;
    const list=node(dialog,"div","","af-list");
    function draw() {
      list.replaceChildren(); folder=select.value; search=input.value;
      for(const f of all) {
        const p=byId.get(f.id);
        if(!p || (folder && f.folder!==folder) || ![p.name,f.tags,f.note,f.folder].join(" ").toLowerCase().includes(search.trim().toLowerCase())) continue;
        const card=node(list,"article");card.style.setProperty("--af-color",f.color);
        const head=node(card,"header");
        button(head,f.icon+"  "+p.name,()=>{dialog.close();model.place(f.id);},"af-place");
        button(head,t("编辑","Edit"),()=>edit(f.id,true));
        node(card,"small",f.folder+" · "+"★".repeat(f.priority)+(f.tags ? " · "+f.tags : ""));
        if(f.photo){const img=node(card,"img","","af-photo");img.src=f.photo;img.alt=p.name;}
        if(f.note)node(card,"p",f.note);
        const actions=node(card,"footer");
        if(f.link){const link=node(actions,"a",t("参考链接 ↗","Reference ↗"));link.href=f.link;link.target="_blank";link.rel="noopener noreferrer";}
        const added=model.has(f.id);
        button(actions,added?t("已加入","Added"):t("加入路线","Add to route"),()=>{model.add(f.id);draw();},"af-primary").disabled=added;
      }
      if(!list.children.length)node(list,"p",all.length?t("没有匹配的收藏。","No matches."):t("在地点卡片上点「收藏」，就能在这里分类、查找和加站。","Save a place from its card to organize it and add it to routes here."));
    }
    select.onchange=input.oninput=draw;draw();
  }
  window.atlasFavorites={clean,start,edit,open};
})();

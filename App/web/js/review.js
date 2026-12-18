import {api} from './api.js'
import {escapeHtml as esc,renderMarkdownWithMath} from './tex-parser.js'
const labels={replace:'替换',delete:'删除',insert_before:'前插',insert_after:'后插'}
const tabs={pending:'待处理',accepted:'已采纳',rejected:'已拒绝'}
export function popup(html,cls=''){
  const d=document.createElement('dialog')
  d.className='work-dialog '+cls
  d.innerHTML=html
  document.body.append(d)
  d.onclose=()=>d.remove()
  d.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>d.close())
  d.showModal()
  return d
}
export class Review {
  constructor(host,cb){
    this.host=host
    this.cb=cb
    this.tab='pending'
    this.selected=new Set()
    this.data={items:[],rounds:[]}
    this.host.classList.add('review-pane')
    window.addEventListener('keydown',e=>{
      if(!e.altKey||e.ctrlKey||document.querySelector('dialog[open]')||this.host.offsetWidth===0)return
      const list=this.rows(),idx=list.findIndex(a=>a.id===this.active)
      if(idx<0)return
      if(['ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault()
        if(this.held)this.advance(e.key==='ArrowDown'?1:-1)
        else this.choose(list[Math.min(list.length-1,Math.max(0,idx+(e.key==='ArrowDown'?1:-1)))])
      }else if(this.tab==='pending' && ['Enter','Backspace'].includes(e.key)){
        e.preventDefault()
        if(!e.repeat&&!this.held)this.decide(e.key==='Enter'?'accept':'reject',[this.active])
      }
    })
  }
  rows(){return this.data.items.filter(a=>a.status===this.tab||a.id===this.held?.id)}
  advance(direction=1){
    const rows=this.rows(),at=rows.findIndex(a=>a.id===this.active)
    for(let i=1;i<rows.length;i++){
      const a=rows[(at+i*direction+rows.length)%rows.length]
      if(a.status==='pending')return this.choose(a)
    }
  }
  async load(file){
    if(file!==this.file){this.held=null;this.file=file;this.round=null;this.tab='pending';this.selected.clear()}
    const data=await api.work({action:'review',file,round:this.round})
    if(file!==this.file)return
    const current=data.items.find(a=>a.id===this.active)
    if(!current||current.status==='pending'||data.current!==this.round)this.held=null
    else if(this.tab==='pending'&&this.data.items.some(a=>a.id===current.id&&a.status==='pending')&&
            (this.deciding?.includes(current.id)||this.redoing)){
      const pendingIds=new Set(this.data.items.filter(a=>a.status==='pending').map(a=>a.id))
      const count=data.items.filter(a=>pendingIds.has(a.id)&&a.status!=='pending').length
      this.held={id:current.id,revision:data.revision,count}
    }
    this.data=data
    this.round=data.current
    this.selected=new Set([...this.selected].filter(id=>data.items.some(a=>a.id===id&&a.status==='pending')))
    if(!this.rows().some(a=>a.id===this.active))this.active=this.rows()[0]?.id
    return data
  }
  choose(a){
    if(!a||this.busy)return
    if(a.id!==this.active)this.held=null
    this.active=a.id
    this.draw()
    this.cb.locate(a)
    const card=this.host.querySelector('.suggestion.current')
    if(card){
      const list=card.parentElement,r=card.getBoundingClientRect(),box=list.getBoundingClientRect()
      if(r.top<box.top||r.bottom>box.bottom)list.scrollTop+=r.top-box.top-8
    }
  }
  setData({katexMacros}){this.macros=katexMacros;this.draw()}
  async decide(action,ids,edited){
    if(!ids.length||this.busy||!this.cb.clean())return
    if(ids.length>1&&!confirm('确认'+(action==='accept'?'采纳':'拒绝')+'这 '+ids.length+' 条建议？如有冲突，采纳将整批取消。'))return
    this.deciding=ids
    this.busy=true
    try{
      const res=await this.cb.run(action,{round:this.round,ids,edited,revision:this.data.revision})
      if(!res)return
      this.selected.clear()
      this.draw()
      this.cb.toast(res.done?'本轮已处理完毕，已保存项目版本':(action==='accept'?'已采纳':'已拒绝')+' · '+ids.length+' 条')
      return true
    }finally{this.busy=false;this.deciding=null}
  }
  edit(a,rebind=false){
    const d=popup('<header><h2>'+(rebind?'重新定位':'编辑后采纳')+'</h2><button data-close>×</button></header><p></p><textarea spellcheck="false"></textarea><footer><button data-close>取消</button><button class="primary">确认</button></footer>')
    d.querySelector('p').textContent=rebind?'粘贴当前文件中唯一匹配的原文。重新定位后请再次核对建议。':'修改将按原样写入，包括空格和换行。'
    const ta=d.querySelector('textarea')
    ta.value=rebind?a.quote:a.suggest
    ta.focus()
    d.querySelector('.primary').onclick=async()=>{
      if(!ta.value.trim()){ta.focus();return}
      const ok=rebind?await this.cb.run('rebind',{id:a.id,quote:ta.value,round:this.round,revision:this.data.revision}):await this.decide('accept',[a.id],ta.value)
      if(ok)d.close()
    }
  }
  async guide(){
    if(!this.file?.toLowerCase().endsWith('.tex'))return this.cb.toast('请先打开 TeX 文件')
    if(!this.cb.clean())return
    const d=popup('<header><h2>AI 审读</h2><button data-close>×</button></header><label>审读轮次<select><option value="new">新建轮次</option></select></label><input maxlength="80"><p>每条建议须有明确的改动和理由。无法直接修改的问题留在聊天中讨论。</p><footer><button data-close>取消</button><button class="primary">生成并复制指令</button></footer>')
    const sel=d.querySelector('select'),name=d.querySelector('input')
    const current=this.data.rounds.find(r=>r.id===this.round)
    if(current)sel.add(new Option('追加到 '+current.name,current.id))
    name.value='第 '+(this.data.rounds.length+1)+' 轮审读'
    sel.onchange=()=>name.hidden=sel.value!=='new'
    name.select()
    const button=d.querySelector('.primary')
    button.onclick=async()=>{
      button.disabled=true
      let id=sel.value
      if(id==='new'){
        if(!name.value.trim()){button.disabled=false;return}
        const result=await this.cb.run('new',{name:name.value.trim()})
        if(!result){button.disabled=false;return}
        id=result.id
      }
      this.held=null;this.round=id;this.tab='pending';this.selected.clear()
      await this.cb.refresh()
      const command='& "'+this.cb.app()+'/runtime/python/python.exe" -B -X utf8 "'+this.cb.app()+'/scripts/ai_annotate.py" '
      const args=' --file "'+this.cb.path()+'" --round '+id
      const prompt=[
        '请只读审读 '+this.cb.path()+'。严禁直接修改 TeX、项目数据和历史版本。',
        '仅提交能由我直接采纳或拒绝的具体修改。每条只解决一个问题，给出准确原文、简明中文理由及可直接写入的完整 LaTeX。保留必要的空格、标点和换行。避免建议之间重叠。',
        '禁止提交单纯评价、表扬、疑问、待办事项、笼统方向或需要我自行改写的批注。尚无可靠修正的证明缺口、文献疑点和理论问题仅在聊天中报告，不要猜造证明或文献。',
        '使用 PowerShell 运行以下专用脚本。先查看本轮已有建议，避免重复。',command+'list'+args,
        '将建议整理为 UTF-8 JSON 数组，保存在项目目录外的临时文件中。每项包括 quote（逐字原文）、line（原文起始行，从 1 开始）、body（理由）、action（replace、delete、insert_before 或 insert_after）和 suggest（删除时省略，其他必填）。引文须唯一，必要时扩展上下文。插入内容原样拼接。',
        command+'batch'+args+' --input "建议文件的实际路径.json"',
        '提交后再次 list 核对。无可执行改动时只在聊天中说明。','本轮重点：'
      ].join('\n')
      d.close()
      try{await navigator.clipboard.writeText(prompt);this.cb.toast('已复制本轮 AI 审读指令')}
      catch{const copy=popup('<h2>复制审读指令</h2><textarea readonly></textarea><footer><button data-close>完成</button></footer>');copy.querySelector('textarea').value=prompt;copy.querySelector('textarea').select()}
    }
  }
  draw(){
    const h=this.host,{items,rounds}=this.data,rows=this.rows(),pending=items.filter(a=>a.status==='pending')
    const held=rows.find(a=>a.id===this.held?.id)
    this.cb.highlight(held?.status==='accepted'?held:null)
    const old=h.querySelector('.suggestions')?.scrollTop||0
    const n=this.selected.size
    h.innerHTML='<div class="review-head"><div class="review-line"><strong>审阅</strong><span>'+ (items.length-pending.length)+' / '+items.length+' 已处理</span><button class="more" title="轮次操作">•••</button></div><select aria-label="选择轮次"></select><progress value="'+(items.length-pending.length)+'" max="'+(items.length||1)+'"></progress><div class="review-tabs"></div><div class="bulk"></div></div><div class="suggestions"></div>'
    const sel=h.querySelector('select')
    sel.hidden=!rounds.length
    for(const r of rounds)sel.add(new Option(r.name,r.id,false,r.id===this.round))
    sel.onchange=async()=>{this.held=null;this.round=sel.value;this.tab='pending';this.selected.clear();await this.cb.refresh()}
    h.querySelector('.more').onclick=()=>this.more()
    const add=(parent,label,fn,cls='')=>{
      const b=document.createElement('button');b.textContent=label;b.className=cls;b.onclick=fn;parent.append(b);return b
    }
    for(const [t,label] of Object.entries(tabs))add(h.querySelector('.review-tabs'),label+' '+items.filter(a=>a.status===t).length,()=>{this.held=null;this.tab=t;this.selected.clear();this.active=this.rows()[0]?.id;this.draw()},this.tab===t?'chosen':'')
    const bulk=h.querySelector('.bulk')
    if(this.tab==='pending'&&pending.length){
      if(n){
        add(bulk,'取消选择 '+n,()=>{this.selected.clear();this.draw()})
        add(bulk,'采纳所选',()=>this.decide('accept',[...this.selected]),'primary')
        add(bulk,'拒绝所选',()=>this.decide('reject',[...this.selected]))
      }else{
        add(bulk,'全选',()=>{this.selected=new Set(pending.map(a=>a.id));this.draw()})
        add(bulk,'全部采纳',()=>this.decide('accept',pending.map(a=>a.id)),'subtle')
      }
    }
    const list=h.querySelector('.suggestions')
    if(!rows.length){
      list.innerHTML='<div class="review-empty"><strong>'+(items.length?(this.tab==='pending'?'本轮已完成':'暂无记录'):rounds.length?'等待 AI 提交建议':'开始第一轮审读')+'</strong><p>复制指令交给 AI，建议会自动出现在这里。</p></div>'
      add(list.firstChild,'AI 审读',()=>this.guide(),'primary')
    }
    for(const a of rows){
      const card=document.createElement('section'),open=a.id===this.active
      card.className='suggestion'+(open?' current':'')
      const conflict=a.status==='pending'&&a.anchorStatus==='orphaned'
      card.innerHTML='<div class="review-line"></div><div class="reason"></div>'
      const top=card.firstChild
      if(a.status==='pending'){
        const check=document.createElement('input');check.type='checkbox';check.checked=this.selected.has(a.id)
        check.onchange=()=>{if(check.checked)this.selected.add(a.id);else this.selected.delete(a.id);this.draw()}
        top.append(check)
      }
      add(top,labels[a.action]+'  ·  L'+a.anchor.startLine,()=>this.choose(a),'jump')
      if(a===held){
        const status=document.createElement('strong')
        status.textContent=tabs[a.status]
        status.className='result-status '+a.status
        top.append(status)
      }
      const reason=card.querySelector('.reason')
      reason.innerHTML=renderMarkdownWithMath(a.body,this.macros)
      add(top,'定位',()=>this.choose(a),'locate').title='定位到正文和源码'
      card.onclick=e=>{
        if(e.target.closest('button,input,summary,a,textarea'))return
        const selection=window.getSelection()
        if(!selection.isCollapsed&&card.contains(selection.anchorNode))return
        this.choose(a)
      }
      if(conflict)add(top,'原文已变化',()=>this.edit(a,true),'warning')
      if(open){
        const code=(label,text,cls)=>{
          const t=document.createElement('details');t.open=true
          t.innerHTML='<summary>'+label+'</summary><pre class="'+cls+'">'+esc(text)+'</pre>';card.append(t)
        }
        code(a.status==='rejected'?'原文（已保留）':'原文',a.quote,a.status==='rejected'?'':'removed')
        if(a.action!=='delete')code(a.status==='rejected'?'未采用的建议':a.action==='replace'?'修改为':'插入内容',a.applied??a.suggest,a.status==='rejected'?'':'added')
        if(a.status==='pending'){
          const bar=document.createElement('div');bar.className='decision';card.append(bar)
          if(conflict)add(bar,'重新定位',()=>this.edit(a,true))
          else add(bar,'采纳',()=>this.decide('accept',[a.id]),'primary')
          add(bar,'拒绝',()=>this.decide('reject',[a.id]))
          if(!conflict&&a.action!=='delete')add(bar,'编辑后采纳',()=>this.edit(a))
        }else if(a===held){
          const bar=document.createElement('div');bar.className='review-result';card.append(bar)
          if(this.data.undo&&this.held.revision===this.data.revision){
            const label=this.held.count>1?'撤销整批（'+this.held.count+' 条）':a.status==='accepted'?'撤销采纳':'撤销拒绝'
            add(bar,label,()=>this.cb.run('undo',{revision:this.held.revision}),'undo-result')
          }
          if(pending.length)add(bar,'下一条',()=>this.advance(),'primary next')
          else bar.append('本轮已完成')
        }
      }
      list.append(card)
    }
    list.scrollTop=old
  }
  more(){
    const d=popup('<header><h2>审阅记录</h2><button data-close>×</button></header><p>Alt + Enter 采纳，Alt + Backspace 拒绝，Alt + ↑ / ↓ 切换。</p><footer><button class="old">旧版批注</button><button class="copy">复制本轮记录</button><button class="warning">删除本轮</button></footer>')
    d.querySelector('.old').onclick=async()=>{
      const {notes}=await api.work({action:'legacyNotes',file:this.file})
      const p=d.querySelector('p')
      p.style.whiteSpace='pre-wrap';p.textContent=notes.map(a=>(a.anchor?.exactTeX||'')+'\n'+a.body+'\n'+(a.suggestedTeX||'')).join('\n\n')||'没有旧版批注'
    }
    d.querySelector('.copy').onclick=async()=>{
      await navigator.clipboard.writeText(this.data.items.map(a=>[tabs[a.status],a.body,a.quote,a.applied??a.suggest].join('\n')).join('\n\n'))
      d.close();this.cb.toast('已复制审阅记录')
    }
    d.querySelector('.warning').onclick=async()=>{
      if(this.round&&confirm('删除这一轮的审阅记录？已采纳的正文保持不变。')){
        d.close();await this.cb.run('remove',{round:this.round,revision:this.data.revision})
      }
    }
  }
}

import {api} from './api.js'
import {escapeHtml as esc,renderMarkdownWithMath} from './tex-parser.js'
const labels={replace:'修改',delete:'删除',insert_before:'前插',insert_after:'后插'}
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
    this.order=localStorage.getItem('review-order')==='source'?'source':'round'
    this.selected=new Set()
    this.data={items:[]}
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
  rows(){
    const rows=this.data.items.filter(a=>a.status===this.tab||a.id===this.held?.id)
    if(this.tab!=='pending'&&this.order==='round'){
      rows.sort((a,b)=>b.roundNumber-a.roundNumber||a.anchor.startLine-b.anchor.startLine||a.pos-b.pos)
    }
    return rows
  }
  advance(direction=1){
    if(this.held&&!this.held.id)return this.choose(this.rows()[0])
    const rows=this.rows(),at=rows.findIndex(a=>a.id===this.active)
    for(let i=1;i<rows.length;i++){
      const a=rows[(at+i*direction+rows.length)%rows.length]
      if(a.status==='pending')return this.choose(a)
    }
  }
  async load(file){
    if(file!==this.file){this.held=null;this.file=file}
    const token=this.loadToken=Symbol()
    const data=await api.work({action:'review',file,projectReview:true})
    if(file!==this.file||this.loadToken!==token)return
    const pending=new Set(data.items.filter(a=>a.status==='pending').map(a=>a.id))
    const submitted=this.deciding?.ids
    const previous=submitted||new Set(this.data.items.filter(a=>a.status==='pending').map(a=>a.id))
    const changed=(submitted||this.redoing)?data.items.filter(a=>previous.has(a.id)&&a.status!=='pending'):[]
    if(this.tab==='pending'&&changed.length){
      const single=changed.length===1&&!this.deciding?.batch
      this.held={id:single?changed[0].id:null,revision:data.revision,count:changed.length,status:changed[0].status}
      this.active=this.held.id
      this.selected.clear()
    }else if(this.held?.revision!==data.revision)this.held=null
    this.data=data
    this.selected=new Set([...this.selected].filter(id=>pending.has(id)))
    if(!this.rows().some(a=>a.id===this.active))this.active=this.rows()[0]?.id
    return data
  }
  choose(a){
    if(!a||this.busy||(a.file!==this.file&&!this.cb.clean()))return
    if(a.id===this.active&&(!this.held||this.held.id===a.id))return this.cb.locate(a)
    this.held=null
    this.active=a.id
    this.draw()
    this.cb.locate(a)
    const card=this.host.querySelector('.suggestion.current')
    if(card){
      const list=card.parentElement,r=card.getBoundingClientRect(),box=list.getBoundingClientRect()
      if(r.top<box.top||r.bottom>box.bottom)list.scrollTop+=r.top-box.top-8
    }
  }
  setData({katexMacros}){
    const same=this.drawnData===this.data && this.macros?.__sig===katexMacros.__sig
    this.macros=katexMacros
    if(!same)this.draw()
    else if(this.held)this.paintResult()
  }
  paintResult(){
    const held=this.held&&this.data.items.find(a=>a.id===this.held.id)
    this.cb.highlight(held?.file===this.file&&held?.status==='accepted'?held:null)
  }
  finish(){
    this.held=null
    this.selected.clear()
    this.active=this.rows()[0]?.id
    this.draw()
  }
  confirmBatch(action,ids){
    if(this.busy||!this.cb.clean())return
    const keys=new Set(ids)
    const targets=new Set(this.data.items.filter(a=>keys.has(a.id)).map(a=>a.file))
    const verb=action==='accept'?'采纳':'拒绝'
    const bar=this.host.querySelector('.bulk')
    bar.replaceChildren()
    const note=document.createElement('div')
    note.className='batch-note'
    note.textContent=targets.size+' 个文件，共 '+ids.length+' 条。'+(action==='accept'?'若有冲突，整批不修改。':'')
    const cancel=document.createElement('button'),ok=document.createElement('button')
    cancel.textContent='取消'
    cancel.onclick=()=>this.draw()
    ok.textContent='确认'+verb
    ok.className='primary'
    ok.onclick=()=>this.decide(action,ids,undefined,true)
    bar.append(note,cancel,ok)
    cancel.focus({preventScroll:true})
  }
  async decide(action,ids,edited,batch=false){
    if(!ids.length||this.busy||!this.cb.clean())return
    const revision=this.data.revision
    const verb=action==='accept'?'采纳':'拒绝'
    this.deciding={ids:new Set(ids),batch}
    this.busy=true
    const bar=this.host.querySelector('.bulk')
    this.host.setAttribute('aria-busy','true')
    bar.replaceChildren()
    const note=document.createElement('div')
    note.className='batch-note'
    note.setAttribute('role','status')
    note.textContent='正在'+verb+' '+ids.length+' 条建议…'
    bar.append(note)
    try{
      if(batch)await new Promise(resolve=>setTimeout(resolve,0))
      const res=await this.cb.run(action,{ids,edited,revision})
      if(!res)return
      this.cb.toast(res.done?'建议已处理完毕，已保存项目版本':'已'+verb+' · '+ids.length+' 条')
      return true
    }finally{
      this.busy=false
      this.deciding=null
      this.host.removeAttribute('aria-busy')
      if(note.isConnected)this.draw()
    }
  }
  resultActions(bar,add,pending){
    const result=this.held
    if(this.data.undo&&result.revision===this.data.revision){
      const label=result.id?'撤销':pending.length?'撤销整批':'撤销全部'
      add(bar,label,()=>this.cb.run('undo',{revision:result.revision}),'undo-result')
    }
    if(pending.length)add(bar,'下一条',()=>{
      if(result.id)this.advance()
      else this.choose(pending[0])
    },'primary next')
    else add(bar,'完成',()=>this.finish(),'primary finish')
  }
  async reopen(a){
    if(this.busy||!this.cb.clean())return
    this.busy=true
    try{
      const result=await this.cb.run('reopen',{file:a.file,round:a.batch,id:a.id,status:a.status,revision:this.data.revision})
      if(!result)return
      this.held=null
      this.tab='pending'
      this.selected.clear()
      this.active=a.id
      this.draw()
      const card=this.host.querySelector('.suggestion.current')
      if(card)card.parentElement.scrollTop+=card.getBoundingClientRect().top-card.parentElement.getBoundingClientRect().top-8
      this.cb.toast('已撤销，建议已回到待处理')
    }finally{this.busy=false}
  }
  edit(a,rebind=false){
    const d=popup('<header><h2>'+(rebind?'重新定位':'编辑后采纳')+'</h2><button data-close>×</button></header><p></p><textarea spellcheck="false"></textarea><footer><button data-close>取消</button><button class="primary">确认</button></footer>')
    d.querySelector('p').textContent=rebind?'粘贴当前文件中唯一匹配的原文。重新定位后请再次核对建议。':'修改将按原样写入，包括空格和换行。'
    const ta=d.querySelector('textarea')
    ta.value=rebind?a.quote:a.suggest
    ta.focus()
    d.querySelector('.primary').onclick=async()=>{
      if(!ta.value.trim()){ta.focus();return}
      const ok=rebind?await this.cb.run('rebind',{id:a.id,quote:ta.value,file:a.file,round:a.batch,revision:this.data.revision}):await this.decide('accept',[a.id],ta.value)
      if(ok)d.close()
    }
  }
  async guide(){
    if(!this.file?.toLowerCase().endsWith('.tex'))return this.cb.toast('请先打开 TeX 文件')
    if(!this.cb.clean())return
    const d=popup('<header><h2>AI 审读</h2><button data-close>×</button></header><p></p><textarea placeholder="审读重点（选填）" rows="3"></textarea><footer><button data-close>取消</button><button class="primary">复制审读指令</button></footer>')
    d.querySelector('p').textContent='审读 '+this.file+'，新建议将合并到项目的待处理列表。'
    d.querySelector('.primary').onclick=async()=>{
      this.held=null;this.tab='pending';this.selected.clear();this.draw()
      const command='& "'+this.cb.app()+'/runtime/python/python.exe" -B -X utf8 "'+this.cb.app()+'/scripts/ai_annotate.py" '
      const args=' --file "'+this.cb.path()+'"'
      const prompt=[
        '请只读审读 '+this.cb.path()+'。严禁直接修改 TeX、项目数据和历史版本。',
        '仅提交能由我直接采纳或拒绝的具体修改。每条只解决一个问题，给出准确原文、简明中文理由及可直接写入的完整 LaTeX。保留必要的空格、标点和换行。避免建议之间重叠。',
        '禁止提交单纯评价、表扬、疑问、待办事项、笼统方向或需要我自行改写的批注。尚无可靠修正的证明缺口、文献疑点和理论问题仅在聊天中报告，不要猜造证明或文献。',
        '使用 PowerShell 运行以下专用脚本。先查看当前文件已有建议，避免重复。',command+'list'+args,
        '将建议整理为 UTF-8 JSON 数组，保存在项目目录外的临时文件中。每项包括 quote（逐字原文）、line（原文起始行，从 1 开始）、body（理由）、action（replace、delete、insert_before 或 insert_after）和 suggest（删除时省略，其他必填）。引文须唯一，必要时扩展上下文。插入内容原样拼接。',
        command+'batch'+args+' --input "建议文件的实际路径.json"',
        '提交后再次 list 核对。无可执行改动时只在聊天中说明。',d.querySelector('textarea').value.trim()
      ].join('\n')
      d.close()
      try{await navigator.clipboard.writeText(prompt);this.cb.toast('已复制 AI 审读指令')}
      catch{const copy=popup('<h2>复制审读指令</h2><textarea readonly></textarea><footer><button data-close>完成</button></footer>');copy.querySelector('textarea').value=prompt;copy.querySelector('textarea').select()}
    }
  }
  draw(resetScroll=false){
    const h=this.host,{items}=this.data,rows=this.rows(),pending=items.filter(a=>a.status==='pending')
    const held=rows.find(a=>a.id===this.held?.id)
    this.drawnData=this.data
    this.paintResult()
    const old=resetScroll?0:h.querySelector('.suggestions')?.scrollTop||0
    const n=this.selected.size
    h.innerHTML='<div class="review-head"><div class="review-line"><strong>审阅</strong><button class="more" title="审阅记录">•••</button></div><div class="review-tabs"></div><div class="bulk"></div></div><div class="suggestions"></div>'
    const more=h.querySelector('.more')
    more.onclick=()=>this.more()
    if(this.tab!=='pending'){
      const order=document.createElement('select')
      order.className='review-order'
      order.setAttribute('aria-label','建议排序')
      order.add(new Option('轮次倒序','round'))
      order.add(new Option('正文顺序','source'))
      order.value=this.order
      order.onchange=()=>{
        this.order=order.value
        localStorage.setItem('review-order',this.order)
        this.active=this.rows()[0]?.id
        this.draw(true)
      }
      more.before(order)
    }
    const add=(parent,label,fn,cls='')=>{
      const b=document.createElement('button');b.textContent=label;b.className=cls;b.onclick=fn;parent.append(b);return b
    }
    for(const [t,label] of Object.entries(tabs))add(h.querySelector('.review-tabs'),label+(items.some(a=>a.status===t)?' '+items.filter(a=>a.status===t).length:''),()=>{this.held=null;this.tab=t;this.selected.clear();this.active=this.rows()[0]?.id;this.draw(true)},this.tab===t?'chosen':'')
    const bulk=h.querySelector('.bulk')
    const result=this.tab==='pending'&&this.held
    if(!result&&this.tab==='pending'&&pending.length){
      if(n){
        add(bulk,'取消选择 '+n,()=>{this.selected.clear();this.draw()})
        add(bulk,'采纳所选',()=>this.confirmBatch('accept',[...this.selected]),'primary')
        add(bulk,'拒绝所选',()=>this.confirmBatch('reject',[...this.selected]))
      }else{
        add(bulk,'全选',()=>{this.selected=new Set(pending.map(a=>a.id));this.draw()})
        add(bulk,'全部采纳',()=>this.confirmBatch('accept',pending.map(a=>a.id)),'subtle')
      }
    }
    const list=h.querySelector('.suggestions')
    if(result&&!result.id){
      list.innerHTML='<div class="review-empty"><strong>'+tabs[result.status]+' '+result.count+' 条建议</strong><p>'+(pending.length?'还有 '+pending.length+' 条待处理':'已保存项目版本')+'</p><div class="review-result"></div></div>'
      this.resultActions(list.querySelector('.review-result'),add,pending)
    }else if(!rows.length){
      list.innerHTML='<div class="review-empty"><strong>'+(items.length?(this.tab==='pending'?'已全部处理':'暂无记录'):'暂无建议')+'</strong><p>复制指令交给 AI，建议会自动出现在这里。</p></div>'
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
      add(top,labels[a.action]+' · L'+a.anchor.startLine,()=>this.choose(a),'jump').title='定位到正文和源码'
      if(a===held){
        const status=document.createElement('strong')
        status.textContent=tabs[a.status]
        status.className='result-status '+a.status
        top.append(status)
      }
      const source=document.createElement('small')
      source.className='suggestion-origin'
      const page=a.pdf?.page||a.body.match(/^PDF 第 (\d+) 页/)?.[1]
      source.textContent=(a.origin==='PDF'?'PDF 批注'+(page?' · 第 '+page+' 页':''):'AI 审读')+' · '+a.file
      const reason=card.querySelector('.reason')
      card.insertBefore(source,reason)
      reason.innerHTML=renderMarkdownWithMath(a.origin==='PDF'?a.body.replace(/^PDF 第 \d+ 页 · /,''):a.body,this.macros)
      if(this.tab!=='pending'){
        const round=document.createElement('span')
        round.className='round-number'
        round.textContent='第 '+a.roundNumber+' 轮'
        top.append(round)
      }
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
          const bar=document.createElement('div')
          bar.className='review-result'
          card.append(bar)
          this.resultActions(bar,add,pending)
        }else{
          const bar=document.createElement('div')
          bar.className='review-result'
          card.append(bar)
          const accepted=a.status==='accepted'
          const undo=add(bar,accepted?'撤销采纳':'撤销拒绝',()=>this.reopen(a),'reopen')
          undo.title=accepted?'仅还原这一处修改，并退回待处理':'退回待处理，保留当前正文'
          if(accepted&&a.anchorStatus!=='valid'){
            undo.disabled=true
            const hint=document.createElement('small')
            hint.textContent='无法唯一核对修改处，请在版本历史中对照。'
            bar.append(hint)
          }
        }
      }
      list.append(card)
    }
    list.scrollTop=result&&!result.id?0:old
    const actions=list.querySelector('.suggestion.current .review-result')
    if(actions){
      const area=list.getBoundingClientRect(),buttons=actions.getBoundingClientRect()
      if(buttons.bottom>area.bottom-12)list.scrollTop+=buttons.bottom-area.bottom+12
      else if(buttons.top<area.top+8)list.scrollTop+=buttons.top-area.top-8
    }
  }
  more(){
    const d=popup('<header><h2>审阅记录</h2><button data-close>×</button></header><p>Alt + Enter 采纳，Alt + Backspace 拒绝，Alt + ↑ / ↓ 切换。</p><footer><button class="old">旧版批注</button><button class="copy">复制项目审阅记录</button></footer>')
    d.querySelector('.old').onclick=async()=>{
      const {notes}=await api.work({action:'legacyNotes',file:this.file})
      const p=d.querySelector('p')
      p.style.whiteSpace='pre-wrap';p.textContent=notes.map(a=>(a.anchor?.exactTeX||'')+'\n'+a.body+'\n'+(a.suggestedTeX||'')).join('\n\n')||'没有旧版批注'
    }
    d.querySelector('.copy').onclick=async()=>{
      await navigator.clipboard.writeText(this.data.items.map(a=>[a.file,tabs[a.status],a.body,a.quote,a.applied??a.suggest].join('\n')).join('\n\n'))
      d.close();this.cb.toast('已复制审阅记录')
    }
  }
}

"""Project history. Immutable content objects and an atomically replaced index."""
from pathlib import Path
import json, hashlib, uuid, time, os, shutil, msvcrt, difflib
from contextlib import contextmanager

from .tex_meta import collect_project_context

def uid():
    return uuid.uuid4().hex[:16]

def encoded(x):
    return json.dumps(x,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf8')

def digest(data):
    return hashlib.sha256(data).hexdigest()

def write(path,data):
    path.parent.mkdir(exist_ok=True,parents=True)
    tmp=path.with_name('.'+uid()+'.tmp')
    try:
        with tmp.open('xb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)

def locate(a,text):
    if a.get('blocked'):return None
    q=a['quote']
    if not q:return None
    if a['hash']==digest(text.encode()):
        return a['pos'] if text.startswith(q,a['pos']) else None
    candidates=[]
    i=text.find(q)
    while i>=0:
        left,right=a['left'],a['right']
        j=i+len(q)
        if ((not left and i==0) or (left and text[:i].endswith(left))) and (
            (not right and j==len(text)) or (right and text.startswith(right,j))):
            candidates.append(i)
        i=text.find(q,i+1)
    if len(candidates)==1:return candidates[0]
    # Allow a paragraph to move intact. Never select the first of several hits.
    if text.find(q)==text.rfind(q) and q in text and len(q)>=10 and not a.get('repeated'):
        i=text.index(q)
        if (a['left'] and text[:i].endswith(a['left'][-12:])) or (a['right'] and text.startswith(a['right'][:12],i+len(q))):
            return i
    return None

def bind(a,text,pos):
    j=pos+len(a['quote'])
    a.update(pos=pos,left=text[max(0,pos-36):pos],right=text[j:j+36],
             line=text.count('\n',0,pos)+1,hash=digest(text.encode()),repeated=text.find(a['quote'])!=text.rfind(a['quote']))

def suggestion(data,text):
    action=data.get('action')
    if action not in ('insert_before','insert_after','replace','delete'):
        raise ValueError('必须指定 replace、delete、insert_before 或 insert_after')
    body=data.get('body','').strip()
    q=data.get('quote','').replace('\r\n','\n')
    s=data.get('suggest','').replace('\r\n','\n')
    if not q.strip() or not body:raise ValueError('需要精确原文和具体理由')
    if action=='delete':
        if s:raise ValueError('删除建议请勿填写替换文本')
    elif not s.strip() or (action=='replace' and s==q):
        raise ValueError('请给出有实际改动的完整 LaTeX')
    hits=[]
    i=text.find(q)
    while i>=0:
        if not data.get('line') or text.count('\n',0,i)+1==int(data['line']):hits.append(i)
        if len(hits)>1:break
        i=text.find(q,i+1)
    if len(hits)!=1:raise ValueError('原文缺失、行号不符或定位不唯一，请扩展原文范围')
    a=dict(id=uid(),body=body,quote=q,suggest=s,action=action,status='pending')
    bind(a,text,hits[0])
    return a

def diff(a,b):
    out=[]
    x,y=a.splitlines(keepends=True),b.splitlines(keepends=True)
    for tag,i,j,k,l in difflib.SequenceMatcher(None,x,y,autojunk=False).get_opcodes():
        for n in range(max(j-i,l-k)):
            out.append([tag,i+n+1 if i+n<j else None,x[i+n] if i+n<j else '',
                        k+n+1 if k+n<l else None,y[k+n] if k+n<l else ''])
    return out

class History:
    def __init__(self,folder,root,meta):
        self.folder=folder
        self.root=root.resolve()
        self.main=meta['main']
        self.base=folder/'history'
        self.base.mkdir(exist_ok=True,parents=True)
        self.index=self.base/'index.json'
        self.recovery=self.base/'rollback.json'
        self.cache={}
        self.undo=[]
        self.redo=[]

    def path(self,rel):
        p=self.root/rel
        if not p.resolve().is_relative_to(self.root) or p.resolve()!=p or ':' in rel or '..' in Path(rel).parts or Path(rel).is_absolute():
            raise ValueError('非法项目路径')
        return p

    def put(self,raw):
        key=digest(raw)
        path=self.base/'objects'/key
        if not path.exists():write(path,raw)
        return key

    def get(self,key):
        if len(key)!=64 or not all(c in '0123456789abcdef' for c in key):raise ValueError('无效版本对象')
        raw=(self.base/'objects'/key).read_bytes()
        if digest(raw)!=key:raise ValueError('历史文件校验失败')
        return raw

    def files(self):
        result={}
        def fail(e):raise e
        if not self.root.is_dir():raise ValueError('项目目录已移动，已停止写入')
        for parent,dirs,files in os.walk(self.root,onerror=fail):
            d=Path(parent)
            dirs[:]=[v for v in dirs if v not in ('.git','.tex-annotator-snapshots','__pycache__') and not (d/v).is_symlink() and not (d/v).is_junction()]
            for name in files:
                f=d/name
                if f.is_symlink() or name.endswith(('.tmp_save','.tmp','.synctex.gz','.aux','.log','.fls','.fdb_latexmk','.toc','.out','.blg','.bcf','.run.xml')):continue
                rel=f.relative_to(self.root).as_posix()
                stat=f.stat()
                mark=(stat.st_mtime_ns,stat.st_size,stat.st_ino)
                if self.cache.get(rel,(None,))[0]!=mark:
                    self.cache[rel]=(mark,self.put(f.read_bytes()))
                result[rel]=self.cache[rel][1]
        return result

    def capture(self):
        return dict(files=self.files(),review=self.put(encoded(self.rounds)))

    def commit(self):
        self.data['review']=self.put(encoded(self.rounds))
        self.data['revision']=uid()
        write(self.index,encoded(self.data))

    @contextmanager
    def lock(self,cli=False):
        with (self.base/'lock').open('a+b') as guard:
            guard.seek(0)
            msvcrt.locking(guard.fileno(),msvcrt.LK_LOCK,1)
            try:
                if not self.index.exists():
                    if cli:raise ValueError('请先在桌面软件中新建审读轮次')
                    self.rounds=[]
                    for f in self.root.rglob('*.tex.annotations.json'):
                        try:
                            rel=f.relative_to(self.root).as_posix()[:-len('.annotations.json')]
                            text=self.path(rel).read_text('utf8')
                            items=[]
                            for entry in json.loads(f.read_bytes())['annotations']:
                                anchor=entry.get('anchor',{})
                                try:
                                    item=suggestion(dict(action=entry.get('suggestionAction'),suggest=entry.get('suggestedTeX') or '',
                                        quote=anchor.get('exactTeX',''),body=entry.get('body',''),line=anchor.get('startLine')),text)
                                    if entry.get('status')=='open':items.append(item)
                                except (ValueError,TypeError,AttributeError):pass
                            if items:self.rounds.append(dict(id=uid(),name='旧版待审建议',file=rel,items=items))
                        except (OSError,ValueError,KeyError,TypeError,AttributeError):pass
                    self.data=dict(versions=[],auto=[],next=1)
                    self.record('初始版本',self.capture())
                    self.commit()
                self.data=json.loads(self.index.read_bytes())
                self.rounds=json.loads(self.get(self.data['review']))
                if self.recovery.exists():
                    if cli:raise ValueError('请先在软件中完成恢复')
                    pending=json.loads(self.recovery.read_bytes())
                    if pending['revision']==self.data['revision']:
                        self.install(pending['before'],pending['after'])
                    self.recovery.unlink()
                yield
            finally:
                guard.seek(0)
                msvcrt.locking(guard.fileno(),msvcrt.LK_UNLCK,1)

    def record(self,name,snap,auto=False,dedupe=False):
        entries=self.data['auto' if auto else 'versions']
        if dedupe and entries and entries[-1]['snap']==snap:return
        v=dict(id=uid(),name=name,time=time.time(),snap=snap)
        if not auto:
            v['number']=self.data['next']
            self.data['next']+=1
        entries.append(v)
        if auto:del entries[:-50]

    def install(self,target,source):
        changed=[r for r in set(source)|set(target) if source.get(r)!=target.get(r)]
        for r in changed:
            self.path(r)
            if r in target:self.get(target[r])
        for r in changed:
            p=self.path(r)
            if r in target:write(p,self.get(target[r]))
            else:p.unlink(missing_ok=True)
            self.cache.pop(r,None)

    def transition(self,before,after,label,formal='',track=True):
        if before==after:return
        if self.files()!=before['files']:raise ValueError('文件已被外部修改，请刷新后重试')
        self.record(label+'前',before,True,True)
        if formal:self.record(formal,after)
        write(self.recovery,encoded(dict(revision=self.data['revision'],before=before['files'],after=after['files'])))
        try:
            self.install(after['files'],before['files'])
            self.rounds=json.loads(self.get(after['review']))
            self.commit()
        except Exception:
            self.install(before['files'],after['files'])
            self.recovery.unlink(missing_ok=True)
            raise
        self.recovery.unlink(missing_ok=True)
        if track:
            self.undo.append((before,after,label))
            del self.undo[:-50]
            self.redo.clear()

    def round(self,rid):
        return next((r for r in self.rounds if r['id']==rid),None)

    def append(self,rid,rel,items):
        r=self.round(rid)
        if not r or r['file']!=rel:raise ValueError('请核对轮次编号和文件')
        if not isinstance(items,list) or not items:raise ValueError('需要非空建议列表')
        text=self.path(rel).read_text('utf8')
        batch=[suggestion(item,text) for item in items]
        keys=[(a['pos'],a['quote'],a['action'],a['suggest']) for a in r['items']+batch]
        if len(set(keys))!=len(keys):raise ValueError('存在重复建议，未写入本批次')
        r['items'].extend(batch)
        self.commit()
        return [a['id'] for a in batch]

    def review(self,req):
        rel=req['file']
        text=self.path(rel).read_text('utf8')
        rounds=[r for r in self.rounds if r['file']==rel]
        r=next((x for x in rounds if x['id']==req.get('round')),rounds[-1] if rounds else None)
        rows=[]
        for a in (r or {}).get('items',[]):
            pos=locate(a,text) if a['status']!='accepted' else None
            location=a.get('location')
            if a['status']=='accepted' and location:
                pos=location['pos']
            elif a['status']=='accepted':
                pos=a['pos']
                if a['action']=='insert_after':pos+=len(a['quote'])
            if location is None:
                quote=a.get('applied',a['suggest']) if a['status']=='accepted' else a['quote']
                location=dict(quote=quote,pos=pos,line=a['line'])
            line=text.count('\n',0,pos)+1 if pos is not None else a['line']
            rows.append(dict(a,file=rel,location=location,anchorStatus='valid' if pos is not None else 'orphaned',
                anchor=dict(exactText=a['quote'],exactTeX=a['quote'],startOffset=pos,endOffset=None if pos is None else pos+len(a['quote']),
                    startLine=line,endLine=line+a['quote'].count('\n'),prefix=a['left'],suffix=a['right'])))
        rows.sort(key=lambda a:(a['anchor']['startLine'],a['pos']))
        return dict(undo=bool(self.undo and self.undo[-1][1]['review']==self.data['review']),
                    redo=bool(self.redo and self.redo[-1][0]['review']==self.data['review']),rounds=[dict(id=x['id'],name=x['name']) for x in rounds],items=rows,
            current=r and r['id'],revision=self.data['revision'],count=len(self.data['versions']))

    def decide(self,req,before,r):
        ids=set(req['ids'])
        chosen=[a for a in r['items'] if a['id'] in ids and a['status']=='pending']
        if not ids or len(ids)!=len(chosen):raise ValueError('建议已处理，请重新选择')
        rel=r['file']
        raw=self.get(before['files'][rel])
        text=raw.decode('utf8').replace('\r\n','\n')
        edits=[]
        if req['action']=='accept':
            for a in chosen:
                pos=locate(a,text)
                if pos is None:raise ValueError('原文已变化或位置不唯一，整批未改动。请重新定位或拒绝冲突项。')
                s=req.get('edited',a['suggest'])
                if a['action']=='delete':s=''
                elif not s.strip():raise ValueError('修改内容不能为空')
                if a['action']=='insert_before':s+=a['quote']
                if a['action']=='insert_after':s=a['quote']+s
                if s==a['quote']:raise ValueError('修改内容与原文相同')
                edits.append((pos,pos+len(a['quote']),s))
                a['applied']=req.get('edited',a['suggest'])
            edits.sort()
            if any(a[1]>b[0] for a,b in zip(edits,edits[1:])):
                raise ValueError('所选建议的原文范围重叠，整批未修改。请逐条处理。')
        for a in chosen:a['status']='accepted' if edits else 'rejected'
        files=before['files'].copy()
        if edits:
            new=text
            for i,j,s in reversed(edits):new=new[:i]+s+new[j:]
            for x in self.rounds:
                if x['file']!=rel:continue
                for a in x['items']:
                    if a['status']=='accepted':
                        quote=a.get('applied',a['suggest'])
                        if x is r and a['id'] in ids:
                            old=locate(a,text)
                            offset=old+sum(len(s)-(j-i) for i,j,s in edits if j<=old)
                            if a['action']=='insert_after':offset+=len(a['quote'])
                        else:
                            old=a.get('location',{}).get('pos',a['pos'])
                            offset=old+sum(len(s)-(j-i) for i,j,s in edits if j<=old)
                        a['location']=dict(pos=offset,quote=quote,line=new.count('\n',0,offset)+1)
                        continue
                    pos=locate(a,text)
                    if pos is None:continue
                    if any(i<pos+len(a['quote']) and j>pos for i,j,s in edits):
                        a['blocked']=True
                        continue
                    bind(a,new,pos+sum(len(s)-(j-i) for i,j,s in edits if j<=pos))
            files[rel]=self.put((new.replace('\n','\r\n') if b'\r\n' in raw else new).encode())
        done=all(a['status']!='pending' for a in r['items'])
        self.transition(before,dict(files=files,review=self.put(encoded(self.rounds))),
                        ('采纳' if edits else '拒绝')+str(len(ids))+' 条建议',('完成审读 · '+r['name']) if done else '')
        return dict(done=done)

    def run(self,req):
        action=req['action']
        if action=='fileLocation':
            import subprocess
            path=self.path(req['file'])
            if not path.is_file():raise ValueError('当前文件不存在')
            subprocess.Popen(['explorer.exe','/select,',str(path)])
            return {}
        if action=='review':return self.review(req)
        if action=='legacyNotes':
            f=self.path(req['file']+'.annotations.json')
            return dict(notes=json.loads(f.read_bytes())['annotations'] if f.is_file() else [])
        if action=='history':
            def summary(v):return {k:x for k,x in v.items() if k!='snap'}
            return dict(versions=list(map(summary,self.data['versions'][::-1])),auto=list(map(summary,self.data['auto'][::-1])))
        before=self.capture()
        def get_snap(key):
            if key=='now':return before
            v=next((v for v in self.data['versions']+self.data['auto'] if v['id']==key),None)
            if not v:raise ValueError('版本不存在')
            return v['snap']
        if action=='compare':
            a,b=get_snap(req['left']),get_snap(req['right'])
            names=sorted(set(a['files'])|set(b['files']))
            changes=[n for n in names if a['files'].get(n)!=b['files'].get(n)]
            rel=req.get('file') or next((n for n in changes if n.endswith('.tex')),self.main)
            def content(x):
                if rel not in x['files']:return ''
                if Path(rel).suffix.lower() not in ('.tex','.bib','.cls','.sty','.txt','.json','.bst','.csv','.md','.bbl'):return None
                return self.get(x['files'][rel]).decode('utf8','replace')
            x,y=content(a),content(b)
            def context(snap):
                if not rel.endswith('.tex') or rel not in snap['files']:return {}
                import tempfile
                with tempfile.TemporaryDirectory(dir=self.base) as tmp:
                    root=Path(tmp)
                    for name,key in snap['files'].items():
                        if name.lower().endswith(('.tex','.bib','.sty','.cls')):
                            self.path(name)
                            dest=root/name
                            dest.parent.mkdir(parents=True,exist_ok=True)
                            dest.write_bytes(self.get(key))
                    return collect_project_context(root/rel,root,self.main)
            return dict(fingerprint=digest(encoded(before)),files=names,changed=changes,reviewChanged=a['review']!=b['review'],file=rel,
                        left=x,right=y,contexts=[context(a),context(b)],lines=diff(x,y) if None not in (x,y) else [])
        if action=='dropVersion':
            v=next((v for v in self.data['versions'] if v['id']==req['version']),None)
            if not v or v['number']==1:raise ValueError('初始版本受保护')
            self.data['versions'].remove(v)
            self.commit()
        elif action=='version':
            self.record(req['name'].strip() or '手动版本',before)
            self.commit()
        elif action=='fork':
            return self.fork(get_snap(req['version']),req['name'])
        elif action=='restore':
            target=get_snap(req['version'])
            if req.get('expected') and req['expected']!=digest(encoded(before)):
                raise ValueError('项目自预览后发生变化。请重新核对后恢复。')
            self.record('恢复前保留',before,dedupe=True)
            self.transition(before,target,'恢复项目')
        elif action in ('undo','redo'):
            if req.get('revision') and req['revision']!=self.data['revision']:raise ValueError('审读记录已更新，请刷新后重试')
            src,dst=(self.undo,self.redo) if action=='undo' else (self.redo,self.undo)
            if not src:raise ValueError('没有可撤销的操作')
            a,b,label=src[-1]
            old,new=(b,a) if action=='undo' else (a,b)
            if before!=old:raise ValueError('项目或审读记录已变化，请使用版本历史，避免覆盖新内容')
            self.transition(old,new,label,track=False)
            dst.append(src.pop())
        elif action=='save':
            rel=req['file']
            raw=self.get(before['files'][rel])
            if req.get('sha') and digest(raw)[:16]!=req['sha']:raise ValueError('外部文件已修改，已停止覆盖')
            text=req['content'].replace('\r\n','\n')
            if b'\r\n' in raw:text=text.replace('\n','\r\n')
            files=before['files'].copy()
            files[rel]=self.put(text.encode())
            self.transition(before,dict(before,files=files),'保存源码')
        elif action=='new':
            rel=req['file']
            if not rel.lower().endswith('.tex') or rel not in before['files']:raise ValueError('请选择 TeX 文件')
            self.record('审读前 · '+req['name'],before,dedupe=True)
            self.undo.clear()
            self.redo.clear()
            r=dict(id=uid(),name=req['name'],file=rel,items=[])
            self.rounds.append(r)
            self.commit()
            return dict(id=r['id'])
        elif action in ('accept','reject','remove','rebind'):
            if req.get('revision')!=self.data['revision']:raise ValueError('审读列表已更新，请重新确认')
            r=self.round(req['round'])
            if not r or r['file']!=req['file']:raise ValueError('轮次不匹配')
            if action in ('accept','reject'):return self.decide(req,before,r)
            if action=='remove':self.rounds.remove(r)
            else:
                a=next(a for a in r['items'] if a['id']==req['id'] and a['status']=='pending')
                text=self.path(r['file']).read_text('utf8')
                fresh=suggestion(dict(a,quote=req['quote'],line=req.get('line')),text)
                fresh['id']=a['id']
                a.clear()
                a.update(fresh)
            self.transition(before,dict(before,review=self.put(encoded(self.rounds))),'删除轮次' if action=='remove' else '重新定位')
        else:raise ValueError('未知操作')
        return {}

    def fork(self,snap,name):
        from desktop import save
        pid=uid()[:12]
        folder=self.folder.parent/pid
        dest=self.root.parent/('Project ['+pid[:6]+']')
        dest.mkdir()
        try:
            for rel,key in snap['files'].items():
                self.path(rel)
                write(dest/rel,self.get(key))
            m=dict(id=pid,name=name,main=self.main,directory=dest.name,time=time.time(),imported=False)
            clone=History(folder,dest,m)
            clone.rounds=json.loads(self.get(snap['review']))
            clone.data=dict(versions=[],auto=[],next=1)
            clone.record('从历史版本创建',clone.capture())
            clone.commit()
            save(folder,m)
            return m
        except Exception:
            shutil.rmtree(dest,ignore_errors=True)
            raise

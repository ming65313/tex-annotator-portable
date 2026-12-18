using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Drawing;
using System.Collections.Generic;
using System.Windows.Forms;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Desktop : Form {
    static string app = AppDomain.CurrentDomain.BaseDirectory;
    static bool testing = Environment.GetEnvironmentVariable("TEX_DESKTOP_TEST")=="1";
    static string data = Path.Combine(app,testing?"build\\test":"Data");
    static Desktop library;
    static Dictionary<string, Desktop> windows = new Dictionary<string,Desktop>();
    static JavaScriptSerializer json = new JavaScriptSerializer();
    static EventWaitHandle wake;
    WebView2 view = new WebView2();
    Process server;
    string id,origin,selected,paper;
    bool closing,approved,ready;
    string Folder {get { return id==null ? data : Path.Combine(data,"Projects",id); }}
    string LayoutFile {get { return Path.Combine(Folder,"layout.json"); }}
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    [STAThread] static void Main(){
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Directory.CreateDirectory(data);
        bool first;
        wake = new EventWaitHandle(false, EventResetMode.AutoReset,
            "Local\\TeXAnnotatorDesktop"+data.ToLowerInvariant().GetHashCode(),out first);
        if(!first){wake.Set();return;}
        ShowLibrary();
        ThreadPool.RegisterWaitForSingleObject(wake,delegate(object o,bool timed){
            try{ Desktop w = library ?? new List<Desktop>(windows.Values)[0];
                 w.BeginInvoke(new Action(ShowLibrary)); }catch{}
        },null,-1,false);
        Application.Run();
    }
    static void ShowLibrary(){
        if(library==null) library=new Desktop(null);
        library.RaiseWindow();
    }
    void RaiseWindow(){
        if(WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
        Show(); Activate(); BringToFront();
    }
    Desktop(string key){
        id=key;
        Text="TeX Annotator";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        MinimumSize=new Size(880,590);
        Size=id==null?new Size(1100,740):new Size(1480,940);
        var boundsFile=Path.Combine(Folder,"bounds.txt");
        if(File.Exists(boundsFile)){
            try{
                var b=Array.ConvertAll(File.ReadAllLines(boundsFile),int.Parse);
                var rect=new Rectangle(b[0],b[1],b[2],b[3]);
                if(Screen.FromRectangle(rect).WorkingArea.IntersectsWith(rect)){
                    StartPosition=FormStartPosition.Manual; Bounds=rect;
                    if(b[4]==1) WindowState=FormWindowState.Maximized;
                }
            }catch{}
        }
        BackColor=Color.WhiteSmoke;
        view.Dock=DockStyle.Fill;
        Controls.Add(view);
        Shown+=async delegate {try {await Init();}catch(Exception e){Error(e);approved=true;Close();}};
        Activated+=delegate {if(id==null && ready) RefreshLibrary();};
        FormClosing+=CheckClose;
        FormClosed+=delegate {
            try{
                Rectangle r=WindowState==FormWindowState.Normal?Bounds:RestoreBounds;
                File.WriteAllLines(boundsFile,new[]{r.X.ToString(),r.Y.ToString(),r.Width.ToString(),r.Height.ToString(),WindowState==FormWindowState.Maximized?"1":"0"});
            }catch{}
            if(server!=null){try{server.StandardInput.Close();}catch{}server.Dispose();}
            if(id==null)library=null;else {windows.Remove(id);if(library!=null && library.ready)library.RefreshLibrary();}
            if(library==null && windows.Count==0)Application.ExitThread();
        };
    }
    void Error(Exception e){
        if(testing)File.AppendAllText(Path.Combine(data,"result.txt"),e.ToString());
        else MessageBox.Show(this,e.Message,"TeX Annotator",MessageBoxButtons.OK,MessageBoxIcon.Warning);
    }
    async void CheckClose(object sender,FormClosingEventArgs e){
        if(approved||!ready||id==null)return;
        e.Cancel=true;
        if(closing)return;
        closing=true;
        try{
            if(await view.ExecuteScriptAsync("window.canLeave?.()")=="false" &&
                MessageBox.Show(this,"源码尚未保存。确定放弃更改并关闭窗口？","关闭项目",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            string contents=json.Deserialize<string>(await view.ExecuteScriptAsync("window.saveLayout?.()"));
            if(contents!=null) File.WriteAllText(LayoutFile,contents);
        }catch(Exception ex){Error(ex);}
        finally{closing=false;}
        approved=true; Close();
    }
    async Task<string> Run(object request,bool keep=false){
        var info=new ProcessStartInfo(Path.Combine(app,"runtime","python","python.exe"),"-B -X utf8 desktop.py"){
            WorkingDirectory=app, UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,
            RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8};
        var proc=Process.Start(info);
        if(keep)server=proc;
        proc.ErrorDataReceived+=delegate(object sender, DataReceivedEventArgs args){if(testing && args.Data!=null)Trace(args.Data);};
        proc.BeginErrorReadLine();
        byte[] line=Encoding.UTF8.GetBytes(json.Serialize(request)+"\n");
        proc.StandardInput.BaseStream.Write(line,0,line.Length);
        proc.StandardInput.BaseStream.Flush();
        if(!keep)proc.StandardInput.Close();
        Trace("started "+proc.Id); var output=await proc.StandardOutput.ReadLineAsync();Trace("response");
        if(output==null)throw new Exception("项目进程启动失败，请检查 runtime 和程序文件是否完整。");
        if(!keep)proc.Dispose();
        if(output.StartsWith("{")){
            var obj=json.Deserialize<Dictionary<string,object>>(output);
            if(obj.ContainsKey("error"))throw new Exception((string)obj["error"]);
        }
        return output;
    }
    void Trace(string msg){if(testing)File.AppendAllText(Path.Combine(data,"result.txt"),DateTime.Now+" "+id+" "+msg+"\n");}
    async Task Init(){
        Trace("init");
        var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(data,"WebView2"),new CoreWebView2EnvironmentOptions("--no-proxy-server"));
        await view.EnsureCoreWebView2Async(env);
        var core=view.CoreWebView2;
        core.Settings.AreDevToolsEnabled=false;
        core.Settings.AreBrowserAcceleratorKeysEnabled=false;
        core.Settings.IsZoomControlEnabled=false;
        core.Settings.AreDefaultContextMenusEnabled=false;
        core.Settings.IsStatusBarEnabled=false;
        core.NewWindowRequested+=(s,e)=>{e.Handled=true;};
        core.WebMessageReceived+=Message;
        core.NavigationCompleted+=async (s,e)=>{
            Trace("nav "+e.WebErrorStatus); ready=e.IsSuccess;
            if(!ready){Error(new Exception("窗口加载失败 "+e.WebErrorStatus));return;}
            if(id==null) RefreshLibrary();
            if(testing) await Smoke();
        };
        if(id==null){
            origin=new Uri(Path.Combine(app,"web","home.html")).AbsoluteUri;
            Text="项目库  ·  TeX Annotator";
        }else{
            var config=json.Deserialize<Dictionary<string,string>>(await Run(new{action="open",id=id},true));
            paper=config["root"];
            origin="https://project-"+id+".invalid/index.html";
            core.SetVirtualHostNameToFolderMapping("project-"+id+".invalid",Path.Combine(app,"web"),CoreWebView2HostResourceAccessKind.Deny);
            Text=config["name"]+"  ·  TeX Annotator";
            if(File.Exists(LayoutFile))await core.AddScriptToExecuteOnDocumentCreatedAsync("try{window.savedLayout=JSON.parse("+json.Serialize(File.ReadAllText(LayoutFile))+")}catch{}");
        }
        core.NavigationStarting+=(s,e)=>{if(e.Uri.Split('#')[0]!=origin)e.Cancel=true;};
        Trace("navigate "+origin); core.Navigate(origin);
    }
    async void RefreshLibrary(){
        try{var result=await Run(new{action="list"});if(!IsDisposed && ready)view.CoreWebView2.PostWebMessageAsJson(result);}
        catch(Exception e){if(!IsDisposed)Error(e);}
    }
    void Open(string key){
        if(!System.Text.RegularExpressions.Regex.IsMatch(key,"^[a-f0-9]{12}$"))return;
        if(!windows.ContainsKey(key))windows[key]=new Desktop(key);
        windows[key].RaiseWindow();
    }
    SemaphoreSlim pipe = new SemaphoreSlim(1,1);
    async Task Forward(string msg){
        await pipe.WaitAsync();
        try{
            if(IsDisposed)return;
            var bytes=Encoding.UTF8.GetBytes(msg+"\n");
            await server.StandardInput.BaseStream.WriteAsync(bytes,0,bytes.Length);
            await server.StandardInput.BaseStream.FlushAsync();
            string reply=await server.StandardOutput.ReadLineAsync();
            if(reply==null)throw new Exception("项目进程已退出，请重新打开项目。");
            if(!IsDisposed)view.CoreWebView2.PostWebMessageAsJson(reply);
        }finally{pipe.Release();}
    }
    async void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e){
        try{
            if(e.Source.Split('#')[0]!=origin)return;
            if(id!=null){
                string msg=e.TryGetWebMessageAsString();
                if(msg.StartsWith("{")){await Forward(msg);return;}
                if(msg=="home")ShowLibrary();
                if(msg=="folder")Process.Start("explorer.exe","\""+paper+"\"");
                return;
            }
            var req=json.Deserialize<Dictionary<string,string>>(e.WebMessageAsJson);
            string action=req["action"];
            if(action=="libraryFolder"){
                var location=testing?Path.Combine(data,"TestProjects"):Path.Combine(Directory.GetParent(app.TrimEnd(Path.DirectorySeparatorChar)).FullName,"Projects");
                Directory.CreateDirectory(location);
                Process.Start("explorer.exe","\""+location+"\"");
                return;
            }
            if(action=="pick"){
                using(var dlg=new OpenFileDialog{Filter="LaTeX 主文件 (*.tex)|*.tex",Title="选择要导入的项目主文件"}){
                    if(dlg.ShowDialog(this)!=DialogResult.OK)return;
                    selected=dlg.FileName;
                    view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new{file=selected,name=Path.GetFileNameWithoutExtension(selected).ToLower()=="main"?Path.GetFileName(Path.GetDirectoryName(selected)):Path.GetFileNameWithoutExtension(selected)}));
                }
            }else if(action=="open")Open(req["id"]);
            else if(action=="create"||action=="rename"||action=="pin"||action=="archive"){
                req.Remove("source");
                if(action=="create" && req["kind"]=="import"){
                    if(selected==null)throw new Exception("请先选择主文件");
                    req["source"]=selected;
                }
                var row=json.Deserialize<Dictionary<string,object>>(await Run(req));
                if(IsDisposed)return;
                string key=(string)row["id"];
                if(action=="create")Open(key);
                if(action=="rename" && windows.ContainsKey(key))windows[key].Text=row["name"]+"  ·  TeX Annotator";
                await view.ExecuteScriptAsync("finish()");
                RefreshLibrary();
            }
        }catch(Exception ex){if(!IsDisposed){Error(ex);var reset=view.ExecuteScriptAsync("unlock()");}}
    }
    async Task Smoke(){
        await Task.Delay(1400);
        var r=await view.ExecuteScriptAsync(id==null?"document.querySelectorAll('.row').length":"[window.projectReady,document.querySelector('#current-file-title').textContent,!!window.katex,window.canLeave?.()]");
        File.AppendAllText(Path.Combine(data,"result.txt"),(id??"home")+" "+r+"\n");
        if(id==null){
            Trace("library "+await view.ExecuteScriptAsync("(()=>{const original=projects; projects=[{name:'A',main:'a.tex'},{name:'Z',main:'z.tex',pinned:true},{name:'B',main:'b.tex',archived:true}]; render();const all=[...document.querySelectorAll('.open strong')].map(x=>x.textContent);document.querySelector('[data-filter=archive]').click();const archived=document.querySelector('.open strong').textContent;projects=original;document.querySelector('[data-filter=all]').click();return [all,archived,document.querySelectorAll('aside section button').length]})()"));
            await view.ExecuteScriptAsync("document.querySelector('#create').click(); document.querySelector('#title').value='桌面验证';document.querySelector('.primary').click()");
            await Task.Delay(500);
            await view.ExecuteScriptAsync("document.querySelectorAll('.open')[1]?.click()");
            await Task.Delay(6500);
        }else{
            Trace("preferences "+await view.ExecuteScriptAsync("(()=>{const nav=document.querySelector('#nav-sidebar'),btn=document.querySelector('#btn-toggle-nav'),dlg=document.querySelector('#settings');const old=nav.classList.contains('collapsed');if(old)btn.click();const prefs=document.querySelector('#preferences');const a=prefs.offsetWidth>0;prefs.click();const b=dlg.open;dlg.close();btn.click();const gear=document.querySelector('#compact-settings');const c=gear.offsetWidth>0;gear.click();const d=dlg.open;dlg.close();if(!old)btn.click();return [a,b,c,d]})()"));
            await view.ExecuteScriptAsync(File.ReadAllText(Path.Combine(app,"test-position.js")));
            await Task.Delay(1300);
            Trace("mapping "+await view.ExecuteScriptAsync("window.mapResults"));
            await view.ExecuteScriptAsync("document.querySelector('[data-mode=source]').click(); const ta=document.querySelector('.source-textarea');ta.value+='% "+id+"';ta.dispatchEvent(new Event('input'));document.querySelector('[data-act=save]').click()");
            await Task.Delay(900);
            Trace("saved "+File.ReadAllText(Path.Combine(paper,"main.tex")).Contains(id)+" "+await view.ExecuteScriptAsync("window.canLeave()"));
            if(!File.ReadAllText(Path.Combine(paper,"main.tex")).Contains(id))approved=true;
        }
        Close();
    }
}

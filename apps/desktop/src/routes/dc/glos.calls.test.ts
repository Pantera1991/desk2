import {describe,expect,it,vi} from "vitest";
import {Component} from "./glos.logic";
import {defaultCallRules} from "@/lib/agentCalls";
import {choiceName} from "@/lib/sessionPrompt";

describe("native Agent dzwoni settings",()=>{
  function make() {
    const save=vi.fn(),call=vi.fn();
    const c=new Component({
      callStatus:{rules:{...defaultCallRules(),quiet:false},agents:["custom-agent"],sessions:[{slug:"s",agent:"custom-agent",path:"/projects/example"}],history:[],phoneReady:false},
      saveCallRules:save,call,tr:(s:string)=>s,
    });
    return {c,save,call,vals:()=>c.renderVals() as Record<string,any>};
  }
  it("writes every rule and per-agent choice rather than a local-only switch",()=>{
    const a=make();const v=a.vals();
    v.conditions.forEach((c:any)=>c.toggle());v.agents[0].toggle();v.devices[2].pick();v.toggleQuiet();
    v.editMinutes({target:{value:"7"}});v.editQuietStart({target:{value:"21:30"}});v.editQuietEnd({target:{value:"08:15"}});
    expect(a.save.mock.calls.map(c=>c[0])).toEqual([{approval:true},{tests:true},{deploy:true},{limit:true},{agents:["custom-agent"]},{destination:"both"},{quiet:true},{approvalMinutes:7},{quietStart:1290},{quietEnd:495}]);
    expect(v.agents.map((a:any)=>a.id)).toEqual(["custom-agent"]);
    expect(v.noCallHistory).toBe(true);
  });
  it("tells a chat from a terminal of the same project (L-23)",()=>{
    const a=make();
    const named=[true,false].map((chat)=>({slug:chat?"c":"t",agent:"claude",path:"/p/example",name:choiceName({agent:"claude",path:"/p/example",instance:chat?0:1},chat,(s)=>s)}));
    a.c.props={...a.c.props,callStatus:{...a.c.props.callStatus,sessions:named}};
    expect(a.vals().callSessions).toEqual([{id:"c",name:"claude · example · Czat"},{id:"t",name:"claude · example · Czat CLI #2"}]);
  });
  it("says what still keeps the phone silent",()=>{
    const a=make();
    const hints=(rules:object,phoneReady:boolean)=>{
      a.c.props={...a.c.props,callStatus:{...a.c.props.callStatus,rules:{...defaultCallRules(),...rules},phoneReady}};
      const v=a.vals();return [v.phoneBlocked,v.noAutoCalls];
    };
    expect(hints({destination:"phone"},false)).toEqual([true,true]);
    expect(hints({destination:"mac",approval:true,agents:["claude"]},false)).toEqual([false,false]);
    expect(hints({destination:"both",approval:true},true)).toEqual([false,true]);
    expect(hints({destination:"both",agents:["claude"]},true)).toEqual([false,true]);
    expect(hints({destination:"both",approval:true,agents:["claude"]},true)).toEqual([false,false]);
  });
  it("only offers test calls to a tmux session",()=>{
    const a=make();
    a.c.props={...a.c.props,persistentSessions:false};
    expect(a.vals().showTestCall).toBe(false);
    a.c.props={...a.c.props,persistentSessions:true};
    expect(a.vals().showTestCall).toBe(true);
  });
  it("M-31: without tmux says what is missing and how to get it, before a call is tried",()=>{
    const a=make();
    expect(a.vals().callsNeedTmux).toBe(false);
    a.c.props={...a.c.props,persistentSessions:false,tmuxMissing:true};
    const v=a.vals();
    expect(v.callsNeedTmux).toBe(true);
    expect(v.callsTmuxText).toMatch(/tmux/);
    expect(v.tmuxCommand).toMatch(/install tmux$/);
  });
  it("test call targets the selected actual session",()=>{
    const a=make();a.vals().callNow();expect(a.call).toHaveBeenCalledWith("s");
  });
  it("distinguishes failed and undelivered calls from ended and missed calls in history",()=>{
    const c=new Component({
      callStatus:{
        rules:{...defaultCallRules(),destination:"phone"},agents:["claude"],sessions:[],phoneReady:true,
        history:[
          {id:"1",session:{slug:"s1",agent:"claude",path:"/p/app"},reason:"limit",at:100,destination:"phone",status:"undelivered",laterAt:null},
          {id:"2",session:{slug:"s1",agent:"claude",path:"/p/app"},reason:"limit",at:200,destination:"phone",status:"missed",laterAt:null},
          {id:"3",session:{slug:"s1",agent:"claude",path:"/p/app"},reason:"test",at:300,destination:"mac",status:"failed",laterAt:null},
        ],
      },
      saveCallRules:vi.fn(),call:vi.fn(),tr:(s:string)=>s,
    });
    const h=(c.renderVals() as Record<string,any>).callHistory;
    expect(h.map((x:any)=>x.status)).toEqual(["Telefon nie dostał","Nieodebrane","Nie udało się"]);
  });
  it("defaults call voice to Auto, omits Mac on Windows/Linux, and shows live status",()=>{
    const setCallVoice=vi.fn();
    const c=new Component({
      callStatus:{rules:defaultCallRules(),agents:[],sessions:[],history:[],phoneReady:true},
      saveCallRules:vi.fn(),call:vi.fn(),tr:(s:string)=>s,
      callVoice:"auto",callVoiceConsent:"",isMac:true,
      callVoiceStatus:{choice:"auto",consent:"",effective:"local",reason:"waiting_consent",needsConsent:true,codexReady:true},
      setCallVoice,
    });
    const v1=c.renderVals() as Record<string,any>;
    expect(v1.callVoices.map((x:any)=>[x.name,x.active])).toEqual([
      ["Automatycznie",true],
      ["ChatGPT przez Codexa",false],
      ["Na tym Macu (TinyASR i ZONOS3-Mini)",false],
    ]);
    expect(v1.callVoiceUsesOpenAi).toBe(true);
    expect(v1.callVoiceStatusLine).toContain("czeka na zgodę");
    v1.callVoices[1].pick();
    expect(setCallVoice).toHaveBeenCalledWith("codex");
    c.props={...c.props,callVoice:"local",isMac:false,callVoiceStatus:{choice:"local",consent:"deny",effective:"local",reason:"choice_local",needsConsent:false,codexReady:true}};
    const v2=c.renderVals() as Record<string,any>;
    expect(v2.callVoices[2].name).toBe("Na tym komputerze (TinyASR i ZONOS3-Mini)");
    expect(v2.callVoices[2].name).not.toContain("Mac");
    expect(v2.callVoiceUsesOpenAi).toBe(false);
    expect(v2.callVoiceStatusLine).toContain("wybrano na stałe");
    c.props={...c.props,callVoice:"auto",callVoiceConsent:"allow",callVoiceStatus:{choice:"auto",consent:"allow",effective:"codex_stt",reason:"codex_stt_fallback",needsConsent:false,codexReady:false}};
    const v3=c.renderVals() as Record<string,any>;
    expect(v3.callVoiceStatusLine).toContain("ChatGPT słucha przez Codexa");
    expect(v3.callVoiceHasConsent).toBe(true);
    c.props={...c.props,callVoice:"auto",callVoiceConsent:"",callVoiceStatus:{choice:"auto",consent:"",effective:"local",reason:"custom_endpoint",needsConsent:false,codexReady:false}};
    const v4=c.renderVals() as Record<string,any>;
    expect(v4.callVoiceHasConsent).toBe(false);
    expect(v4.callVoiceStatusLine).toContain("spoza OpenAI");
  });
});

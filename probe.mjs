import { registerHooks } from 'node:module'
let count=0, bytes=0, wait=0
const pending=new WeakMap()
globalThis.probe={
  input(worker,m){
    if(m?.t!=='q'||!['fetch','fetchWarmModules'].includes(m.m))return
    if(!pending.has(worker))pending.set(worker,new Map())
    pending.get(worker).set(m.i,performance.now())
  },
  output(worker,m){
    const encoded=worker.encode(m)
    const start=pending.get(worker)?.get(m.i)
    if(m.t==='s' && start!=null){
      pending.get(worker).delete(m.i)
      wait+=performance.now()-start
      count++
      bytes+=Buffer.byteLength(encoded)
    }
    return encoded
  }
}
process.on('exit',()=>console.log('BENCH',JSON.stringify({count,bytes,wait,wall:performance.now(),rss:process.resourceUsage().maxRSS})))
registerHooks({load(url,context,next){
 const result=next(url,context)
 if(!url.endsWith('/@cloudflare/vitest-plugin/dist/pool/index.mjs'))return result
 let source=Buffer.from(result.source).toString()
 source=source.replace('const d$1 = structuredSerializableParse(m.data);','$& globalThis.probe.input(this,d$1);')
 .replace('this.socket.send(structuredSerializableStringify(toSend));','this.encode=structuredSerializableStringify; this.socket.send(globalThis.probe.output(this,toSend));')
 if(!source.includes('globalThis.probe.output'))throw Error('missing probe')
 return {...result,source}
}})

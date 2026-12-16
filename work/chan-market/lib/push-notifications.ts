export interface PushNotice {
  title:string;
  message:string;
  priority?:'min'|'low'|'default'|'high'|'urgent';
}
export interface PushResult {ok:boolean;status:number}
/** Send a phone notification through ntfy.sh. The topic is a bearer secret:
 * Treat the topic as an unguessable capability identifier, not authenticated encryption:
 * public ntfy.sh topics can be read or published to by anyone who knows the name. */
export async function sendPhonePush(
  topic:string,
  notice:PushNotice,
  options:{fetcher?:(url:string,init:RequestInit)=>Promise<Response>}={}
):Promise<PushResult> {
  if(!/^[A-Za-z0-9_-]{16,64}$/.test(topic))throw new Error('Push topic must be a configured 16–64 character topic name.');
  if(!notice.title.trim()||!notice.message.trim())throw new Error('Push title and message are required.');
  const fetcher=options.fetcher??fetch;
  const response=await fetcher(`https://ntfy.sh/${topic}`,{
    method:'POST',
    headers:{'Content-Type':'text/plain; charset=utf-8','Title':notice.title.slice(0,120),'Priority':notice.priority??'default'},
    body:notice.message.slice(0,4000),
    signal:AbortSignal.timeout(10000),
  });
  if(!response.ok)throw new Error(`Phone push failed with HTTP ${response.status}.`);
  return {ok:true,status:response.status};
}

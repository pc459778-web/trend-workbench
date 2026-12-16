import { sendPhonePush } from '../lib/push-notifications.ts';

const topic=process.env.NTFY_TOPIC||'';
if(!topic) throw new Error('NTFY_TOPIC is not configured; refusing to send a test notification.');
await sendPhonePush(topic,{
  title:'Trend Workbench · 手机推送测试',
  message:'这是一条手动触发的测试通知。手机接收通道正常；本消息不是交易信号，也不会触发自动下单。',
  priority:'default',
});
console.log('Test notification accepted by ntfy.');

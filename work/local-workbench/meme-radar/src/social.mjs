export function socialGate({ twitter, followerCount = 0, duplicateSocial = null, capability }) {
  if (!twitter) return { status: 'FAIL', score: 0, reason: '没有X账号' };
  if (duplicateSocial === true) return { status: 'FAIL', score: 0, reason: '社媒链接疑似复用' };
  if (!capability?.available) {
    return { status: 'UNVERIFIED', score: 0, reason: capability?.reason || '无法读取X评论，不能确认真人社区' };
  }
  return {
    status: 'UNVERIFIED', score: 0,
    reason: `已检测到X后端${capability.backend}，评论真实性解析器尚未完成联调`
  };
}

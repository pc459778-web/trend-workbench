/** The tier describes one spot fill, in USDT, and only affects its depiction. */
export const battleDeployments = [
  {tier:'infantry',min:0,zh:'步兵开枪',en:'Infantry fire'},
  {tier:'grenade',min:10_000,zh:'手榴弹',en:'Grenade'},
  {tier:'armor',min:30_000,zh:'炮击',en:'Cannon'},
  {tier:'artilleryAir',min:50_000,zh:'重炮＋单机空袭',en:'Heavy artillery + airstrike'},
  {tier:'atomic',min:100_000,zh:'原子弹',en:'Atomic blast'},
  {tier:'atomicHeavy',min:250_000,zh:'巨型原子弹',en:'Giant atomic blast'},
] as const;

export type BattleTier = typeof battleDeployments[number]['tier'];

export function battleUnit(notional:number) {
  return battleDeployments.findLast(r=>notional>=r.min)??battleDeployments[0];
}
export function battleTier(notional:number):BattleTier {
  return battleUnit(notional).tier;
}

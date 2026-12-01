import type {PricingRule} from '../shared/contracts';
export const laserMedia='Laser colour';
export const printProducts=[
 {label:'Laser colour A4',paper:'A4',media:laserMedia,method:'ordinary'},
 {label:'Laser colour A3',paper:'A3',media:laserMedia,method:'ordinary'},
 {label:'Photo print paper A4',paper:'A4',media:'Photo paper',method:'photo'},
 {label:'Photo print board A4',paper:'A4',media:'Photo board',method:'photo'}
] as const;
export function findProductRate(rules:readonly PricingRule[],product:typeof printProducts[number],duplex:boolean){
 return rules.find(rule=>rule.paper===product.paper&&rule.method===product.method&&rule.media===product.media&&rule.duplex===duplex);
}
export function findDocumentProductRate(rules:readonly PricingRule[],paper:string,media:string,duplex:boolean){
 const product=printProducts.find(item=>item.media===media&&item.paper===paper);
 return product&&findProductRate(rules,product,duplex);
}

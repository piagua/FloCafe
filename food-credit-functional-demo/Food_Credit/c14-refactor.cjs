'use strict'
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
process.chdir(path.join(__dirname,'FloCafe'))
function extract(file,start,end,dest,imports,exported,importLine,remove=[]){
 let s=fs.readFileSync(file,'utf8')
 if(fs.existsSync(dest))return
 const a=s.indexOf(start),b=s.indexOf(end,a)
 assert(a>=0&&b>a,file)
 const block=s.slice(a,b).trim()
 fs.writeFileSync(dest,imports+'\n\nexport '+block+'\n')
 s=importLine+'\n'+s.slice(0,a)+s.slice(b)
 for(const substring of remove){assert(s.includes(substring));s=s.replace(substring,'')}
 fs.writeFileSync(file,s)
}
extract('main/routes/bills.ts','function structuredBillFailure(','function paymentValidationError(','main/routes/bill-operation-failure.ts',
 "import type { Request } from 'express';\nimport { randomUUID } from 'node:crypto';\nimport { cloudSync } from '../services/cloud-sync';\nimport { isOperationReference, serializeOperationFailure } from '../lib/operation-failure';",'structuredBillFailure',
 "import { structuredBillFailure } from './bill-operation-failure';",
 ["import { cloudSync } from '../services/cloud-sync';\n","  isOperationReference,\n","  serializeOperationFailure,\n"])
extract('frontend/src/lib/order-attempt.ts','const PAYMENT_DISPLAY_CODES = [','const CHARGE_DISPLAY_CODES = [','frontend/src/lib/payment-display-codes.ts',
 '','PAYMENT_DISPLAY_CODES',"import { PAYMENT_DISPLAY_CODES } from './payment-display-codes';")
const modal='frontend/src/components/pos/PaymentModal.tsx'
let s=fs.readFileSync(modal,'utf8')
if(!s.includes('...CREDIT_DISPLAY_MESSAGES')){
 const start=s.indexOf("        credit_lab_denied:")
 const end=s.indexOf('        payment_method_unavailable:',start)
 assert(start>=0 && end>start)
 const entries=s.slice(start,end)
 const component='frontend/src/components/pos/CreditLabInfo.tsx'
 if(!fs.readFileSync(component,'utf8').includes('export const CREDIT_DISPLAY_MESSAGES'))fs.appendFileSync(component,'\nexport const CREDIT_DISPLAY_MESSAGES = {\n'+entries+'};\n')
 s=s.slice(0,start)+'        ...CREDIT_DISPLAY_MESSAGES,\n'+s.slice(end)
 s=s.replace("import CreditLabInfo from './CreditLabInfo';","import CreditLabInfo, { CREDIT_DISPLAY_MESSAGES } from './CreditLabInfo';")
 s=s.replace("'use client';\n\n","'use client';\n")
 fs.writeFileSync(modal,s)
}

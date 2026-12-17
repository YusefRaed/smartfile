import { LIMITS } from './config.js';
import { AppError } from './util.js';
export async function ensureSeed() { return true; }
export function limitsFor(role){const l=role==='vip'||role==='admin'?LIMITS.vip:LIMITS.free;return{max_mb:l.maxMb,history_limit:l.history,history_hours:l.historyHours,ocr_pages:l.ocrPages};}
export function assertRole(user,roles){if(!user)throw new AppError('Authentication required.',401);if(user.is_active===false)throw new AppError('Account not found or disabled.',401);if(roles&&!roles.includes(user.role))throw new AppError('You do not have permission to do this.',403);}

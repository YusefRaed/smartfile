const TOKEN_KEY = 'sf_tokens';
const readTokens = () => {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); }
  catch { return null; }
};

async function request(path, method = 'GET', body = undefined, retry = true) {
  const tokens = readTokens();
  const headers = { 'Content-Type': 'application/json' };
  if (tokens?.access) headers.Authorization = `Bearer ${tokens.access}`;
  const options = { method, headers };
  if (body !== undefined) options.body = JSON.stringify(body);

  let response = await fetch(`/api${path}`, options);
  if (response.status === 401 && retry && tokens?.refresh && path !== '/auth/refresh') {
    const refreshResponse = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: tokens.refresh })
    });
    if (refreshResponse.ok) {
      const data = await refreshResponse.json();
      localStorage.setItem(TOKEN_KEY, JSON.stringify({ ...tokens, ...data.tokens }));
      return request(path, method, body, false);
    }
    localStorage.removeItem(TOKEN_KEY);
  }

  if (!response.ok) {
    const contentType = response.headers.get('content-type') || '';
    let message = `Request failed (${response.status}).`;
    if (contentType.includes('application/json')) {
      const data = await response.json();
      message = data.error || message;
    } else {
      message = (await response.text()) || message;
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  return contentType.includes('application/json') ? response.json() : response;
}

const apiGet = (path) => request(path, 'GET');
const apiPost = (path, body) => request(path, 'POST', body);
const apiDelete = (path) => request(path, 'DELETE');

// Download is a GET request whose response is a binary file.
async function apiBlob(path) {
  const tokens = readTokens();
  const headers = {};
  if (tokens?.access) headers.Authorization = `Bearer ${tokens.access}`;
  let response = await fetch(`/api${path}`, { method: 'GET', headers });
  if (response.status === 401 && tokens?.refresh) {
    const refreshed = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh: tokens.refresh })
    });
    if (refreshed.ok) {
      const data = await refreshed.json();
      const updatedTokens = { ...tokens, ...data.tokens };
      localStorage.setItem(TOKEN_KEY, JSON.stringify(updatedTokens));
      response = await fetch(`/api${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${updatedTokens.access}` }
      });
    }
  }
  if (!response.ok) {
    const type = response.headers.get('content-type') || '';
    let message = `Request failed (${response.status}).`;
    if (type.includes('application/json')) message = (await response.json()).error || message;
    const error = new Error(message); error.status = response.status; throw error;
  }
  const cd = response.headers.get('content-disposition') || '';
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  let name = null;
  try { name = m ? decodeURIComponent(m[1]) : null; } catch { name = null; }
  return { blob: await response.blob(), name };
}

import { LEVELS,LIMITS,OCR_LANGS,OPS } from './config.js';
import { assertRole,limitsFor } from './domain.js';
import * as P from './processing.js';
import { AppError } from './util.js';
async function blobToBase64(blob){const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';const chunk=0x8000;for(let i=0;i<bytes.length;i+=chunk)binary+=String.fromCharCode(...bytes.subarray(i,i+chunk));return btoa(binary);}
export const MAX_IMAGES=40;
// JPG to PDF with many pictures: one PDF, one page per picture, in the order given.
async function createImagesJob(user,files,progress){
 assertRole(user);const lim=limitsFor(user.role);
 if(!files.length)throw new AppError('Choose at least one picture first.');
 if(files.length>MAX_IMAGES)throw new AppError(`Choose up to ${MAX_IMAGES} pictures at a time.`);
 for(const f of files){const ext=f.name.includes('.')?f.name.split('.').pop().toLowerCase():'';
  if(!OPS.jpg_to_pdf.inputs.includes(ext))throw new AppError(`"${f.name}" is not a JPG or PNG. This tool accepts only: ${OPS.jpg_to_pdf.inputs.map(x=>'.'+x).join(', ')} files.`);
  try{await P.validateFile(f,ext,lim.max_mb*1048576);}catch(e){throw new AppError(`"${f.name}": ${e.message}`+(e.message.includes('too large')&&user.role==='user'?` VIP allows ${LIMITS.vip.maxMb} MB.`:''),e.status);}}
 let output=null,note=null,error=null;
 try{const r=await P.run('jpg_to_pdf',files,{maxBytes:lim.max_mb*1048576},progress);output=r.blob;note=r.note;}catch(e){error=e instanceof AppError?e.message:'Processing failed. A picture may be corrupted or unsupported.';if(error.includes('limit')&&user.role==='user')error+=` VIP allows ${LIMITS.vip.maxMb} MB.`;}
 const first=files[0].name.split(/[\\/]/).pop();const stem=first.replace(/\.[^.]+$/,'').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').slice(0,80)||'pictures';
 const label=files.length>1?`${first} (+${files.length-1} more)`:first;
 const download_name=files.length>1?`${stem}-and-${files.length-1}-more.pdf`:`${stem}.pdf`;
 const total=files.reduce((n,f)=>n+f.size,0);
 const d=await apiPost('/jobs',{file_name:label,format:'jpg',size_bytes:output?output.size:Math.min(total,lim.max_mb*1048576),operation:'jpg_to_pdf',options:{images:files.length},output_base64:output?await blobToBase64(output):null,output_format:'pdf',download_name,error_message:error});
 return {job:d.job,message:note||d.message,error};
}
export async function createJob(user,file,op,opts={},progress=()=>{}){
 if(op==='jpg_to_pdf'&&Array.isArray(file))return createImagesJob(user,file,progress);
 assertRole(user);const {level='medium',lang='eng',targetBytes=0}=opts;const lim=limitsFor(user.role);
 if(!(op in OPS)||!(level in LEVELS)||(op==='ocr'&&!(lang in OCR_LANGS)))throw new AppError('Invalid options.');
 if(!file?.name)throw new AppError('Choose a file first.');const name=file.name.split(/[\\/]/).pop();const ext=name.includes('.')?name.split('.').pop().toLowerCase():'';
 if(!OPS[op].inputs.includes(ext))throw new AppError(`${OPS[op].label} accepts only: ${OPS[op].inputs.map(x=>'.'+x).join(', ')} files.`);
 try{await P.validateFile(file,ext,lim.max_mb*1048576);}catch(e){throw new AppError(e.message+(e.message.includes('too large')&&user.role==='user'?` VIP allows ${LIMITS.vip.maxMb} MB.`:''),e.status);}
 const outExt=OPS[op].out||ext;let output=null,note=null,error=null;
 try{const result=await P.run(op,file,{level,lang,maxOcrPages:lim.ocr_pages,targetBytes:op==='compress'?targetBytes:0},progress);output=result.blob;note=result.note;}catch(e){error=e instanceof AppError?e.message:'Processing failed. The file may be corrupted or unsupported.';if(error.includes('OCR is limited')&&user.role==='user')error+=` VIP allows ${LIMITS.vip.ocrPages} pages.`;}
 const stem=name.replace(/\.[^.]+$/,'').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').slice(0,80)||'file';const download_name=op==='compress'?`${stem}-compressed.${ext}`:op==='ocr'?`${stem}-ocr.pdf`:`${stem}.${outExt}`;
 const base64=output? await blobToBase64(output):null;
 const d=await apiPost('/jobs',{file_name:name,format:ext,size_bytes:file.size,operation:op,options:op==='compress'?{level}:op==='ocr'||op==='pdf_to_word'?{language:lang}:{},output_base64:base64,output_format:outExt,download_name,error_message:error});
 return {job:d.job,message:note||d.message,error};
}
export async function listJobs(user,f={}){assertRole(user);const params=new URLSearchParams(Object.entries(f).filter(([,v])=>v!==''&&v!=null));return apiGet('/jobs?'+params.toString());}
export async function getJob(user,id){assertRole(user);const d=await listJobs(user,{q:'',page:1,perPage:50});return d.items.find(x=>String(x.id)===String(id))||null;}
export async function downloadJob(user,id){assertRole(user);const {blob,name}=await apiBlob(`/jobs/${id}/download`);return{blob,name:name||'download'};}
export async function deleteJob(user,id){assertRole(user);return apiDelete(`/jobs/${id}`);}

// Save a result produced in the browser (PDF editor / organizer) to the user's history.
export async function recordJob(user,file,op,blob,{note=null}={}){
 assertRole(user);if(!(op in OPS))throw new AppError('Invalid options.');
 const lim=limitsFor(user.role);
 if(blob.size>lim.max_mb*1048576)throw new AppError(`The result is larger than your ${lim.max_mb} MB limit.`,413);
 const name=file.name.split(/[\\/]/).pop();const stem=name.replace(/\.[^.]+$/,'').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').slice(0,80)||'file';
 const download_name=`${stem}-${op==='edit_pdf'?'edited':'organized'}.pdf`;
 const d=await apiPost('/jobs',{file_name:name,format:'pdf',size_bytes:file.size,operation:op,options:{},output_base64:await blobToBase64(blob),output_format:'pdf',download_name,error_message:null});
 return {job:d.job,message:note||d.message,download_name};
}

// Save a result of the PDF Tools page (split, crop, ...) to the user's history. The file is already downloaded; this only adds the History entry.
export async function recordResult(user,file,op,blob,{download_name,output_format,options={}}){
 assertRole(user);if(!(op in OPS))throw new AppError('Invalid options.');
 const lim=limitsFor(user.role);
 if(blob&&blob.size>lim.max_mb*1048576)throw new AppError(`The result is larger than your ${lim.max_mb} MB limit, so it was downloaded but not added to History.`,413);
 const name=file.name.split(/[\\/]/).pop();
 const d=await apiPost('/jobs',{file_name:name,format:'pdf',size_bytes:file.size,operation:op,options,output_base64:blob?await blobToBase64(blob):null,output_format:output_format||'pdf',download_name,error_message:null});
 return {job:d.job};
}

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { privatePath } from './local-path.ts';
import type { Store } from './store.ts';

const exec = promisify(execFile);
type Box = { x:number; y:number; width:number; height:number };
type Projection = { width:number; height:number; vertical:number[]; horizontal:number[] };
const bitmapProgram = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
public static class FsraPixels {
  public static void Contrast(Bitmap bitmap) {
    for(int y=0;y<bitmap.Height;y++) for(int x=0;x<bitmap.Width;x++) {
      Color p=bitmap.GetPixel(x,y);
      int v=(int)Math.Max(0,Math.Min(255,((0.299*p.R+0.587*p.G+0.114*p.B)-128)*1.16+128));
      bitmap.SetPixel(x,y,Color.FromArgb(v,v,v));
    }
  }
  public static void Count(Bitmap bitmap,int[] vertical,int[] horizontal) {
    for(int y=0;y<bitmap.Height;y++) for(int x=0;x<bitmap.Width;x++) {
      Color p=bitmap.GetPixel(x,y);
      if(0.299*p.R+0.587*p.G+0.114*p.B<115) {vertical[x]++; horizontal[y]++;}
    }
  }
}
'@
$request=$env:FSRA_LAYOUT_REQUEST | ConvertFrom-Json
$source=[Drawing.Bitmap]::FromFile($request.input)
try {
  $region=$request.box
  if (-not $region) { $region=@{x=0;y=0;width=$source.Width;height=$source.Height} }
  $width=[int][Math]::Min($region.width,$request.width)
  $height=[int][Math]::Max(1,[Math]::Round($region.height*$width/$region.width))
  if ($height -gt 4500) { $width=[int][Math]::Max(1,[Math]::Round($width*4500/$height)); $height=4500 }
  $canvas=[Drawing.Bitmap]::new($width,$height)
  try {
    $graphics=[Drawing.Graphics]::FromImage($canvas)
    try {
      $graphics.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.DrawImage($source,[Drawing.Rectangle]::new(0,0,$width,$height),
        [Drawing.Rectangle]::new($region.x,$region.y,$region.width,$region.height),[Drawing.GraphicsUnit]::Pixel)
    } finally { $graphics.Dispose() }
    if ($request.output) {
      [FsraPixels]::Contrast($canvas)
      $canvas.Save($request.output,[Drawing.Imaging.ImageFormat]::Png)
    } else {
      $vertical=[int[]]::new($width); $horizontal=[int[]]::new($height)
      [FsraPixels]::Count($canvas,$vertical,$horizontal)
      @{width=$source.Width;height=$source.Height;vertical=$vertical;horizontal=$horizontal} | ConvertTo-Json -Depth 3 -Compress
    }
  } finally { $canvas.Dispose() }
} finally { $source.Dispose() }
`;
async function bitmap(input:string, width:number, box?:Box, output?:string) {
  const result = await exec('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',
    Buffer.from(bitmapProgram,'utf16le').toString('base64')],{
    env:{...process.env,FSRA_LAYOUT_REQUEST:JSON.stringify({input,width,box,output})},timeout:60000,windowsHide:true,
  }).catch((error:Error & {stderr?:string;killed?:boolean})=>{
    throw new Error(error.killed ? 'Локальная обработка растра превысила 60 секунд' :
      'System.Drawing не смог обработать растр. '+ String(error.stderr??'').replace(/<[^>]+>/g,' ').slice(0,500));
  });
  return output ? undefined : JSON.parse(result.stdout) as Projection;
}
function lines(values:number[], cross:number, fraction:number) {
  const result:number[] = [];
  for (let i=3; i<values.length-3; i++) {
    if (values[i] < cross*fraction) continue;
    const start = i;
    while (i+1<values.length-3 && values[i+1]>=cross*fraction) i++;
    if (i-start <= Math.max(4,values.length*0.035)) {
      const center=Math.round((start+i)/2);
      const last=result.at(-1);
      if(last!==undefined && center-last<Math.max(3,values.length*0.017)) {
        if(values[center]>values[last]) result[result.length-1]=center;
      } else result.push(center);
    }
  }
  return result;
}
export function detectLayout(p:Projection) {
  const {vertical:v,horizontal:h,width,height} = p;
  const center = Math.floor(v.length/2);
  const band = Math.max(2,Math.floor(v.length*0.03));
  const centerInk = v.slice(center-band,center+band).reduce((a,b)=>a+b,0)/(2*band);
  const average = v.reduce((a,b)=>a+b,0)/v.length;
  const spread = width/height >= 1.45 && average>1 && centerInk < average*0.48;
  const split = spread ? Math.round(width*center/v.length) : width;
  const leaves:Box[] = [{x:0,y:0,width:split,height},...(spread?[{x:split,y:0,width:width-split,height}]:[])];
  const rowLines = lines(h,v.length,0.25).map(n=>Math.round(n*height/h.length));
  const columnLines = lines(v,h.length,0.25).map(n=>Math.round(n*width/v.length));
  return {spread,leafBoxes:leaves,rowLines,columnLines};
}
async function leafLayout(input:string, box:Box, base:string, cropBands:boolean) {
  const leafPath = base+'.png';
  await bitmap(input,1400,box,leafPath);
  const detected = detectLayout((await bitmap(leafPath,360))!);
  const width = Math.min(box.width,1400);
  const height = Math.round(box.height*width/box.width);
  const rows = detected.rowLines.slice(0,32);
  const columns = detected.columnLines.slice(0,20);
  const recordCandidates=rows.slice(1).flatMap((end,i)=>end-rows[i]>height*0.025?[{x:0,y:rows[i],width,height:end-rows[i]}]:[]);
  const columnCandidates=columns.slice(1).flatMap((end,i)=>end-columns[i]>width*0.025?[{x:columns[i],y:0,width:end-columns[i],height}]:[]);
  const files=[];
  if(cropBands){
    for(const [group,boxes] of [['row',recordCandidates],['column',columnCandidates]] as const){
      for(const [i,region] of boxes.slice(0,8).entries()){
        const file=base+'-'+group+'-'+(i+1)+'.png';
        await bitmap(leafPath,1100,region,file);
        files.push({group,index:i+1,file});
      }
    }
  }
  return {box,leafFile:leafPath,
    coordinateSpace:'leaf_image_pixels', imageSize:{width,height},
    recordCandidates,columnCandidates,files,
    status:rows.length<2||columns.length<2?'insufficient_grid_lines':'grid_bands_require_review' };
}
export async function layoutBook(store:Store,id:string,docId:string,options:{from:number;to:number;out:string;cropBands?:boolean}) {
  const input = privatePath(String(store.document(id,docId).path));
  const out = privatePath(options.out);
  const {from,to} = options;
  if (!Number.isInteger(from)||!Number.isInteger(to)||from<1||to<from||to-from>9||to>100000) throw new Error('Укажите не более десяти страниц');
  const pdf = extname(input).toLowerCase()==='.pdf';
  if (!pdf && (from!==1||to!==1)) throw new Error('Для изображения доступна страница 1');
  await mkdir(out,{recursive:false});
  const tmp = pdf ? await mkdtemp(join(tmpdir(),'fsra-layout-')) : undefined;
  try {
    let pages = [{file:input,number:1}];
    if(tmp){
      await exec(process.env.FSRA_PDFTOPPM||'pdftoppm',['-f',String(from),'-l',String(to),'-scale-to','3500','-png',input,join(tmp,'p')],
        {timeout:120000,windowsHide:true});
      pages = (await readdir(tmp)).flatMap(name=>/^p-\d+\.png$/.test(name)?[{file:join(tmp,name),number:Number(name.slice(2,-4))}]:[])
        .sort((a,b)=>a.number-b.number);
      if(pages.length!==to-from+1) throw new Error('PDF не содержит весь диапазон');
    }
    const results=[];
    for(const {file,number} of pages){
      const projection=(await bitmap(file,480))!;
      const layout=detectLayout(projection);
      const leaves=[];
      for(const [index,box] of layout.leafBoxes.entries()) leaves.push(await leafLayout(file,box,join(out,'p'+number+'-'+(index+1)),options.cropBands??false));
      const item={page:number,spread:layout.spread,leaves,status:'layout_candidates_not_transcription'};
      await writeFile(join(out,'p'+number+'.json'),JSON.stringify(item,null,2),{flag:'wx'});
      store.add(id,'layout',{doc:docId,...item});
      results.push(item);
    }
    return {pages:results, output:out, hint:'Полосы между линейками могут включать шапку. Назначение граф и границы записей проверьте по изображению.'};
  } finally { if(tmp) await rm(tmp,{recursive:true,force:true}); }
}

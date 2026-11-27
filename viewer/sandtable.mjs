import * as T from 'three';

export function createBase(width, depth, height) {
  const base = new T.Group();
  const w = Math.max(.12, width + .045), d = Math.max(.12, depth + .045);
  const x = w / 2, z = d / 2, cut = Math.min(.018, x/4, z/4);
  const rim = [[-x+cut,-z],[x-cut,-z],[x,-z+cut],[x,z-cut],
    [x-cut,z],[-x+cut,z],[-x,z-cut],[-x,-z+cut]];
  const line = (coords, color, opacity) => {
    const geom = new T.BufferGeometry();
    geom.setAttribute('position', new T.Float32BufferAttribute(coords,3));
    return new T.LineSegments(geom, new T.LineBasicMaterial({color,transparent:true,opacity,depthWrite:false}));
  };
  const shape = new T.Shape();
  rim.forEach(([u,v],i) => i ? shape.lineTo(u,-v) : shape.moveTo(u,-v));
  shape.closePath();
  const plate = new T.Mesh(new T.ShapeGeometry(shape),new T.MeshBasicMaterial({
    color:0x09292f, transparent:true, opacity:.48, depthWrite:false, side:T.DoubleSide
  }));
  plate.rotation.x = -Math.PI/2;
  plate.position.y = -.001;
  plate.renderOrder = -2;
  const grid = [];
  for (let u = .04; u < x-cut; u += .04) {
    for (const sign of [-1,1]) grid.push(sign*u,0,-z,sign*u,0,z);
  }
  for (let v = .04; v < z-cut; v += .04) {
    for (const sign of [-1,1]) grid.push(-x,0,sign*v,x,0,sign*v);
  }
  grid.push(-x,0,0,x,0,0,0,0,-z,0,0,z);
  const outline = [], corners = [];
  rim.forEach(([u,v],i) => {
    const [a,b] = rim[(i+1)%rim.length];
    outline.push(u,0,v,a,0,b);
    if (i % 2) corners.push(u,.001,v,a,.001,b);
  });
  const border = line(outline,0x65bcb7,.74);
  const accents = line(corners,0xb6ffdb,1);
  const gridLines = line(grid,0x5a9290,.3);
  gridLines.renderOrder = -1;
  base.add(plate,gridLines,border,accents);
  base.position.y = -height/2-.008;
  return {base, front:z, border};
}

// The sprite faces both eyes and is redrawn only when the interaction changes.
export function createStatus() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(new T.SpriteMaterial({map:texture,depthWrite:false}));
  sprite.scale.set(.40,.05,1);
  sprite.visible = false;
  let previous = '';
  function set(text, active) {
    if (text === previous) return;
    previous = text;
    ctx.clearRect(0,0,1024,128);
    ctx.fillStyle = 'rgba(7,27,32,0.92)';
    ctx.beginPath();
    ctx.roundRect(6,10,1012,108,26);
    ctx.fill();
    ctx.strokeStyle = active ? '#ffe1a2' : '#64b9ad';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.font = '500 45px sans-serif';
    ctx.fillStyle = active ? '#fff2ce' : '#d9fff4';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text,512,65,958);
    texture.needsUpdate = true;
  }
  return {sprite,set};
}

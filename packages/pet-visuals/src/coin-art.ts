export interface CoinFaces { front: HTMLCanvasElement; back: HTMLCanvasElement }

export const mirrorCoinSize = .73;

const FACE_RESOLUTION = 144;
const MIRROR_GOLD = {
  rim: ['#ffffe2', '#eab52d', '#fff2a1', '#b1811a'],
  face: ['#fff8c8', '#ffdb4f', '#edb52c', '#ffeb89', '#dfa919', '#ffd54b'],
  highlight: ['#fffef500', '#fffce210', '#fffde9bc', '#fffce200'],
  edge: '#ad7917',
  rib: '#bd861b',
  stamp: '#ffdd60',
  lip: '#fffce8',
  shadow: '#986515',
};

function gradient(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  endX: number,
  endY: number,
  colors: string[],
  stops: number[],
): CanvasGradient {
  const fill = context.createLinearGradient(x, y, endX, endY);
  colors.forEach((color, index) => fill.addColorStop(stops[index], color));
  return fill;
}

function mintFace(symbol: string): HTMLCanvasElement {
  const face = document.createElement('canvas');
  face.width = face.height = FACE_RESOLUTION;
  const context = face.getContext('2d')!;
  context.translate(FACE_RESOLUTION / 2, FACE_RESOLUTION / 2);
  const circle = (radius: number): void => {
    context.beginPath();
    context.arc(0, 0, radius, 0, Math.PI * 2);
  };

  circle(66);
  context.fillStyle = gradient(context, -47, -53, 45, 57, MIRROR_GOLD.rim, [0, .37, .69, 1]);
  context.fill();
  context.lineWidth = 1.8;
  context.strokeStyle = MIRROR_GOLD.edge;
  context.stroke();

  context.globalAlpha = .67;
  for (let ridge = 0; ridge < 48; ridge++) {
    const angle = ridge * Math.PI / 24;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    context.beginPath();
    context.moveTo(x * 57, y * 57);
    context.lineTo(x * 64, y * 64);
    context.strokeStyle = ridge % 2 ? MIRROR_GOLD.rib : MIRROR_GOLD.lip;
    context.stroke();
  }
  context.globalAlpha = 1;

  circle(55);
  context.fillStyle = gradient(context, -24, -58, 33, 61, MIRROR_GOLD.face, [0, .24, .45, .59, .79, 1]);
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = MIRROR_GOLD.rib;
  context.stroke();
  circle(49);
  context.strokeStyle = MIRROR_GOLD.lip;
  context.globalAlpha = .8;
  context.lineWidth = 1.4;
  context.stroke();
  context.globalAlpha = 1;

  if (symbol) {
    context.font = [...symbol].length === 1 ? '800 71px system-ui, sans-serif' : '800 51px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = MIRROR_GOLD.shadow;
    context.lineWidth = 1.5;
    context.strokeStyle = MIRROR_GOLD.shadow;
    context.strokeText(symbol, 1.15, 4.2, 80);
    context.fillText(symbol, 1.15, 4.2, 80);
    context.fillStyle = MIRROR_GOLD.lip;
    context.fillText(symbol, -1.2, .9, 80);
    context.fillStyle = MIRROR_GOLD.stamp;
    context.fillText(symbol, -.1, 2.45, 80);
  }

  circle(54);
  context.save();
  context.clip();
  context.globalAlpha = .84;
  context.fillStyle = gradient(context, -30, -27, -4, 4, MIRROR_GOLD.highlight, [0, .27, .63, 1]);
  context.fillRect(-57, -57, 114, 114);
  context.restore();
  return face;
}

export function createCoinFaces(symbol: string): CoinFaces {
  const face = mintFace(symbol);
  return { front: face, back: face };
}

export function drawCoin(
  context: CanvasRenderingContext2D,
  faces: CoinFaces,
  x: number,
  y: number,
  radius: number,
  turn: number,
  tilt: number,
  opacity: number,
): void {
  const faceWidth = radius * 2 * Math.max(.09, Math.abs(turn));
  const depth = radius * .22 * (1 - Math.abs(turn));
  context.save();
  context.translate(x, y);
  context.rotate(tilt);
  context.globalAlpha = opacity;

  if (depth > .55) {
    context.beginPath();
    context.ellipse(0, 0, faceWidth / 2 + depth, radius * .92, 0, 0, Math.PI * 2);
    context.fillStyle = gradient(context, 0, -radius, 0, radius, MIRROR_GOLD.rim, [0, .38, .64, 1]);
    context.fill();
    context.save();
    context.clip();
    context.fillStyle = MIRROR_GOLD.rib;
    for (let ridge = -7; ridge <= 7; ridge++) {
      context.fillRect(-radius, ridge * radius / 8, radius * 2, .76);
    }
    context.restore();
  }
  const face = turn >= 0 ? faces.front : faces.back;
  context.drawImage(face, -faceWidth / 2 + Math.sign(turn) * depth / 2, -radius, faceWidth, radius * 2);
  context.restore();
}

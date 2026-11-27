import {parsePCD} from './pcd.mjs';
self.onmessage = ({data}) => {
  try {
    const cloud = parsePCD(data);
    self.postMessage({cloud}, [cloud.positions.buffer, cloud.sourceXYZ.buffer, cloud.brightness.buffer]);
  } catch (error) {
    self.postMessage({error: error.message});
  }
};

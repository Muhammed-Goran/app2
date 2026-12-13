import { NestingResult, PackingOptions, ShapeItem, SlabConfig } from '../types/nesting';
import { runDeterministicNesting } from '../utils/packingEngine';

export interface NestingWorkerRequest {
  id: number;
  shapes: ShapeItem[];
  slab: SlabConfig;
  options: PackingOptions;
}

export interface NestingWorkerResponse {
  id: number;
  result: NestingResult;
}

self.onmessage = (event: MessageEvent<NestingWorkerRequest>) => {
  const { id, shapes, slab, options } = event.data;
  const result = runDeterministicNesting(shapes, slab, options);
  const response: NestingWorkerResponse = { id, result };
  self.postMessage(response);
};

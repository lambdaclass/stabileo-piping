import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Scene} from 'three';
import {ModalPlayback} from '../src/modal-playback.ts';

test('modal overlay follows the refined mesh, isolation and pause at survey coordinates', () => {
  const scene = new Scene();
  const mesh = {
    positionsM: [[0,500000,0],[0.05,500000,0],[0.1,500000,0]],
    members: [[8,0,1],[9,1,2]],
    shapes: [[[0,0,0],[0,1,0],[0,0,0]]],
  };
  let cleared = false;
  const animation = new ModalPlayback(scene,mesh,0,0.05,()=>{cleared=true;});
  const {geometry,position} = scene.children[0];
  const y = i => geometry.attributes.position.getY(i)+position.y-500000;
  animation.update(0,new Set(),null);
  assert.equal(geometry.drawRange.count,4);
  assert.equal(y(0),0);
  assert.equal(y(3),0);
  assert.ok(Math.abs(y(1)-0.005)<1e-8);
  animation.update(1000,new Set([9]),null);
  assert.equal(geometry.drawRange.count,2);
  assert.ok(Math.abs(y(1)+0.005)<1e-8);
  animation.paused = true;
  animation.update(1500,new Set(),new Set(['edge:9']));
  assert.ok(Math.abs(y(0)+0.005)<1e-8);
  assert.equal(y(1),0);
  animation.dispose();
  assert.ok(cleared);
  assert.equal(scene.children.length,0);
});

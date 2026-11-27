import * as T from 'three';
import {TableGesture, isHandInput, readInput} from './manipulation.mjs';
import {createStatus} from './sandtable.mjs';

export function createXRInput(scene, table) {
  const gesture = new TableGesture(table);
  const status = createStatus();
  scene.add(status.sprite);
  const tipGeometry = new T.SphereGeometry(.005,12,8);
  const slots = ['left','right'].map(() => {
    const marker = new T.Mesh(tipGeometry,new T.MeshBasicMaterial({color:0x9affec}));
    marker.visible = false;
    scene.add(marker);
    return {marker,source:null,active:null};
  });
  let records = new WeakMap(), held = new WeakSet(), lastTime = 0;

  function clear() {
    records = new WeakMap();
    held = new WeakSet();
    gesture.update(null,null);
    status.sprite.visible = false;
    for (const slot of slots) {
      slot.marker.visible = false;
      slot.source = slot.active = null;
    }
  }

  function attach(session, recenter) {
    clear();
    lastTime = 0;
    for (const [name,pressed,forHand] of [
      ['selectstart',true,true],['selectend',false,true],
      ['squeezestart',true,false],['squeezeend',false,false]
    ]) {
      session.addEventListener(name, ({inputSource}) => {
        if (isHandInput(inputSource) === forHand) {
          if (pressed) held.add(inputSource);
          else held.delete(inputSource);
        }
      });
    }
    session.addEventListener('select', ({inputSource}) => {
      if (!isHandInput(inputSource) && inputSource.targetRayMode === 'tracked-pointer') {
        clear();
        recenter();
      }
    });
    session.addEventListener('visibilitychange',clear);
    session.addEventListener('end',clear,{once:true});
  }

  function update(frame, space, time, surface) {
    if (time-lastTime > 250) clear();
    const alpha = 1-Math.exp(-Math.max(0,time-lastTime)/24);
    lastTime = time;
    if (frame.session.visibilityState !== 'visible') return;
    let hasHand = false, hasController = false;
    for (const slot of slots) slot.next = null;
    for (const source of frame.session.inputSources) {
      const side = source.handedness;
      if (side !== 'left' && side !== 'right') continue;
      const hand = isHandInput(source);
      const slot = slots[side === 'left' ? 0 : 1];
      if (!hand && slot.next) continue;
      let state = records.get(source);
      if (!state) {
        state = {position:new T.Vector3(),filtered:new T.Vector3(),pressed:false,tracked:false};
        records.set(source,state);
      }
      if (!readInput(source,frame,space,state,held.has(source))) {
        state.tracked = false;
        continue;
      }
      if (state.tracked && slot.source === source) state.filtered.lerp(state.position,alpha);
      else state.filtered.copy(state.position);
      state.tracked = true;
      slot.next = source;
      if (hand) hasHand = true;
      else hasController = true;
    }
    for (const slot of slots) {
      if (slot.source && slot.next !== slot.source) {
        gesture.update(null,null);
        const old = records.get(slot.source);
        if (old) old.pressed = old.tracked = false;
      }
      slot.source = slot.next;
      const state = records.get(slot.source);
      slot.active = state?.pressed ? state.filtered : null;
      slot.marker.visible = !!state;
      if (state) {
        slot.marker.position.copy(state.filtered);
        slot.marker.material.color.setHex(state.pressed ? 0xffd18b : 0xa7fff3);
        slot.marker.scale.setScalar(state.pressed ? 1.55 : 1);
      }
    }
    gesture.update(slots[0].active,slots[1].active);
    const count = Number(!!slots[0].active) + Number(!!slots[1].active);
    let tip = '举起双手 · 请开启手部追踪';
    if (count === 2) tip = '双手调整中 · 拉伸缩放，转动旋转';
    else if (count === 1) tip = '正在拖动 · 松开以固定位置';
    else if (hasHand) tip = '单手捏合拖动 · 双手缩放与旋转';
    else if (hasController) tip = '侧握拖动 · 放下手柄可用手势';
    if (surface) {
      surface.border.material.color.setHex(count ? 0xffcf86 : 0x65bcb7);
      status.sprite.position.set(0,surface.base.position.y-.028,surface.front+.02);
      table.localToWorld(status.sprite.position);
      status.sprite.visible = true;
      status.set(tip,count > 0);
    }
  }
  return {attach,update};
}

// The whole phone app in a frame of the page: `window.__scene` says which phone it is, then the steps lead to the scene.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Appearance, Dimensions } from 'react-native-web';
import App from '@mobile/App';
import { C } from '@mobile/src/desk/colors';
import { emit, state } from './computer';
import { goBack, onKeyboard, setKeyboard } from './stubs/react-native';

const S = (window as any).__scene;
Object.assign(state, S.state ?? {});
(Appearance as any).setColorScheme = () => {};
void Dimensions;
createRoot(document.getElementById('root')!).render(<App />);

/** The keyboard of the phone, drawn: what matters is the room that it takes. */
const keys = document.createElement('div');
keys.id = 'keys'; keys.setAttribute('aria-hidden', 'true');
const row = (all: string, side = 0) => `<div style="padding:0 ${side}px">${[...all].map((k) => `<i>${k}</i>`).join('')}</div>`;
keys.innerHTML = `${row('qwertyuiop')}${row('asdfghjkl', 18)}<div><i class="w">⇧</i>${[...'zxcvbnm'].map((k) => `<i>${k}</i>`).join('')}<i class="w">⌫</i></div><div><i class="w">123</i><i class="s">polski</i><i class="w">↵</i></div>`;
keys.addEventListener('mousedown', (e) => e.preventDefault());
document.body.append(keys);
onKeyboard((h) => { keys.style.cssText = `display:${h ? 'flex' : 'none'};height:${h}px`; keys.dataset.look = C.p0 === '#F7F7F8' ? 'light' : 'dark'; });
Object.assign(window, { __phone: { emit, goBack, setKeyboard, colors: () => ({ ...C }) } });

import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import type { PhoneBlock } from '@desk2/protocol';
import { Act, Txt } from './chatKit';
import type { Pictures } from './Markdown';
import { MotionPulse, useChatMotion } from './motion';
import { asImage } from './pictures';
import { C, Icon, ICON, Spinner, themed } from './ui';
import type { Words } from './words';

export type PictureBlock = Extract<PhoneBlock, { kind: 'picture' }>;

/** What can be done with a picture that an agent had made. */
export interface PictureActs {
  /** Copies it into the project and answers where. Missing where there is no project. */
  save?: (id: string) => Promise<string>;
  /** Puts the request for another one into the field, where the user can add what should change. */
  another?: (name: string) => void;
}

/** "16:9" as a number; the place of a picture is as high as the picture will be, so nothing moves when it comes. */
function ratio(shape: string): number {
  const [w, h] = shape.split(':').map(Number);
  return w > 0 && h > 0 ? w / h : 16 / 9;
}

/** A picture that an agent had made: first its place, then the picture with whose limit it used, or why there is none. */
export function MadePicture({ w, block, pictures, acts }: { w: Words; block: PictureBlock; pictures?: Pictures; acts?: PictureActs }) {
  const motion = useChatMotion();
  if (block.state === 'made' && block.id) return <Made w={w} block={block} id={block.id} pictures={pictures} acts={acts} />;
  if (block.state !== 'drawing') {
    return (
      <View style={s.foot}>
        <Icon d={ICON.picture} color={C.muted} />
        <Txt size="sm" muted selectable style={{ flex: 1 }}>{block.text || w.conv.pictureBroken}</Txt>
      </View>
    );
  }
  return (
    <View accessible accessibilityLabel={w.conv.drawing} accessibilityState={{ busy: true }} style={{ gap: 8 }}>
      <View style={[s.box, { aspectRatio: ratio(block.shape) }]} />
      <View style={s.foot}>
        <Icon d={ICON.picture} color={C.muted} />
        <MotionPulse active={motion}><Txt size="sm" muted>{w.conv.drawing}</Txt></MotionPulse>
      </View>
    </View>
  );
}

function Made({ w, block, id, pictures, acts }: { w: Words; block: PictureBlock; id: string; pictures?: Pictures; acts?: PictureActs }) {
  const [jpeg, setJpeg] = useState('');
  const [error, setError] = useState('');
  const [tries, setTries] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ ok: boolean; text: string } | null>(null);
  const name = block.name || w.conv.picture;
  // It is small and from the user's own computer, so unlike a picture in a text it comes without a tap.
  useEffect(() => {
    if (!pictures) return;
    let on = true;
    setError('');
    pictures.read(`artifact:${id}`).then((got) => { if (on) setJpeg(got); }, (e) => { if (on) setError(e instanceof Error ? e.message : String(e)); });
    return () => { on = false; };
  }, [pictures, id, tries]);
  const save = async () => {
    setSaving(true);
    setSaved(null);
    try {
      setSaved({ ok: true, text: w.conv.pictureSaved(await acts!.save!(id)) });
    } catch (e) {
      setSaved({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setSaving(false);
  };
  const note = !pictures ? w.conv.pictureThere : error;
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        accessibilityRole="imagebutton" accessibilityLabel={[name, note].filter(Boolean).join(', ')} accessibilityHint={jpeg ? w.conv.enlarge : error ? w.conv.retry : undefined} accessibilityState={{ busy: !!pictures && !jpeg && !error }}
        disabled={!jpeg && !error} onPress={() => { if (jpeg) pictures?.onOpen({ jpeg, name }); else setTries((n) => n + 1); }} style={[s.box, { aspectRatio: ratio(block.shape) }]}
      >
        {jpeg ? <Image source={{ uri: asImage(jpeg) }} resizeMode="contain" onError={() => { setJpeg(''); setError(w.conv.pictureBroken); }} style={{ width: '100%', height: '100%' }} />
          : note ? <Txt size="sm" color={error ? C.minusText : C.muted} style={{ padding: 16, textAlign: 'center' }}>{note}</Txt> : <Spinner size={24} color={C.accent} />}
      </Pressable>
      <View>
        <Txt size="sm" numberOfLines={2}>{name}</Txt>
        {block.from ? <Txt size="xs" muted>{w.conv.pictureLimit(block.from)}</Txt> : null}
      </View>
      {(acts?.save && !saved?.ok) || acts?.another ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {acts.save && !saved?.ok ? <Act label={w.conv.savePicture} disabled={saving} onPress={() => { void save(); }} /> : null}
          {acts.another ? <Act label={w.conv.anotherPicture} disabled={block.left === 0} onPress={() => acts.another!(name)} /> : null}
        </View>
      ) : null}
      {saved || block.left === 0 ? <Txt size="sm" color={saved && !saved.ok ? C.minusText : C.muted} accessibilityLiveRegion="polite">{saved?.text ?? w.conv.noMorePictures}</Txt> : null}
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  box: { width: '100%', borderRadius: 16, overflow: 'hidden', backgroundColor: C.p1, alignItems: 'center', justifyContent: 'center' },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8 },
}));

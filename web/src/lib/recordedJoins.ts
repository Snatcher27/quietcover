// The joins of the finished demo rounds 2 and 3 on BNB testnet, as its public log lists them. Only used
// when the node that searches the log does not answer. What the contract stores is read live all the same.
import { ADDRESSES } from './config';
import type { Join } from './findJoins';

const COVER = '0xFE1c4FcB5C79FaB4b8FAa43e4cf7076AdEda9bf5';
const RECORDED: Partial<Record<number, readonly Join[]>> = {
  2: [
    {
      who: '0x91BCFe1BED3746ec9048b08d8D5A7a9AAe338bd1',
      hash: '0x426b4c067684e0b5330adb1b9c73cf48145faf203ddf5bb13e377e2b36abdb65',
      block: 150886659,
      time: 1798360169,
    },
    {
      who: '0xFB03292237679725d96029eF48e5067d33c0a586',
      hash: '0xbc94e782ab228548facc68ef965d8163e8b87ecdefe9083bc3624f2cffaf1412',
      block: 150886684,
      time: 1798360180,
    },
    {
      who: '0xe2fD5783CF7e377b789D4cd69fA5A0071Ed45487',
      hash: '0x2f3a7b7dfd24898c31dd4d3e9eaee5ff9e38106ebe5258e751205cc29bedf73d',
      block: 150886706,
      time: 1798360190,
    },
    {
      who: '0xb09086AA68b100a02A558600990F738a1C4D676b',
      hash: '0xb820c6eca91f6187755d412a46952e6f56169a65a3c9a2fc1ab6c2467c02cad1',
      block: 150886731,
      time: 1798360201,
    },
    {
      who: '0xF9f0Ec7f79B99F5a5DEfcC0896101d4F0273bd60',
      hash: '0xb77ca8a1ddd7aecb14b6c5222729b952b999de626e4e4dc852ebdb190ae41665',
      block: 150886753,
      time: 1798360211,
    },
    {
      who: '0xf0249d3C244218CA85118531726ad84fe161C4CE',
      hash: '0x711b6aabc424da93c7690fc716e46f8887004546ba1c6fbd153318252463d61f',
      block: 150886774,
      time: 1798360221,
    },
    {
      who: '0x4947d416aA1a3F3d1691334597CA19577D988258',
      hash: '0x180f8f0dcbed665bee3af9323d16c1cb020993d2a094ccd4a2927086f65fbd48',
      block: 150886803,
      time: 1798360234,
    },
  ],
  3: [
    {
      who: '0x91BCFe1BED3746ec9048b08d8D5A7a9AAe338bd1',
      hash: '0xb01a6d7cc74bd6880b4d8f6783187396a4d44ac38bd57deac39dc1b9b9ddb6ce',
      block: 150888366,
      time: 1798360938,
    },
    {
      who: '0xFB03292237679725d96029eF48e5067d33c0a586',
      hash: '0x4e50c462f3831c6b26a57d5d993abbaaad69b1e9d880bd96ee8243a068b675fa',
      block: 150888386,
      time: 1798360947,
    },
    {
      who: '0xe2fD5783CF7e377b789D4cd69fA5A0071Ed45487',
      hash: '0xa6acb76f68dfa8ecd76514657321d9f39be926faae637e3ed4e73efdacf56000',
      block: 150888408,
      time: 1798360957,
    },
    {
      who: '0xb09086AA68b100a02A558600990F738a1C4D676b',
      hash: '0x2fa69115cf509f1f91b9c6c7978fde1599cac9d36796cefa99e9aea9d701dbb9',
      block: 150888433,
      time: 1798360968,
    },
    {
      who: '0xF9f0Ec7f79B99F5a5DEfcC0896101d4F0273bd60',
      hash: '0x35af3aa834b1937ece82bd1d8868d1150b28bdfd7ac3009db0860ca6e0fad28c',
      block: 150888455,
      time: 1798360978,
    },
    {
      who: '0xf0249d3C244218CA85118531726ad84fe161C4CE',
      hash: '0x8e08278001400dfc71bb06c72008c1e785d0079093aaecb39e22eca16161640f',
      block: 150888479,
      time: 1798360989,
    },
    {
      who: '0x4947d416aA1a3F3d1691334597CA19577D988258',
      hash: '0x30c899c8afa8a15bf6f8d8d6aa76c057ffb1757d3056c08186c6fd6fd2a799f1',
      block: 150888504,
      time: 1798361000,
    },
  ],
};

/** `undefined` unless every join of the round is recorded. */
export function recordedJoins(id: number, count: number): readonly Join[] | undefined {
  const joins = ADDRESSES.quietCover === COVER ? RECORDED[id] : undefined;
  return joins?.length === count ? joins : undefined;
}

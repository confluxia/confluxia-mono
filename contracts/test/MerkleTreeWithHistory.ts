import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { network } from "hardhat";
import { encodeAbiParameters, keccak256, maxUint256, stringToHex, toHex, zeroAddress, zeroHash, type Hex } from "viem";

const { viem, networkHelpers } = await network.create("default");
const fieldSize = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const word = (value: bigint) => toHex(value, { size: 32 });

async function deployTree() {
  const hasher = await viem.deployContract("MockFieldHasher");
  const tree = await viem.deployContract("MerkleTreeWithHistoryMock", [6, hasher.address]);
  return { hasher, tree };
}

function hashFieldPair(left: bigint, right: bigint) {
  const encoded = encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [left, right]);
  return BigInt(keccak256(encoded)) % fieldSize;
}

function hashChildren(left: Hex, right: Hex) {
  const leftValue = BigInt(left);
  const absorbed = (hashFieldPair(leftValue, 0n) + BigInt(right)) % fieldSize;
  return word(hashFieldPair(absorbed, leftValue));
}

function mimcRoundConstants() {
  const constants = [0n];
  let digest = keccak256(stringToHex("mimcsponge"));
  // MiMC-220 uses zero constants in its first and final rounds.
  for (let round = 1; round < 219; round++) {
    digest = keccak256(digest);
    constants.push(BigInt(digest) % fieldSize);
  }
  return constants;
}

function mimcSponge(left: bigint, right: bigint, constants: readonly bigint[]) {
  for (const constant of constants) {
    const power = ((left + constant) % fieldSize) ** 5n;
    [left, right] = [(right + power) % fieldSize, left];
  }
  return [left, (right + left ** 5n) % fieldSize] as const;
}

function rootForLeaves(leaves: Hex[], emptyNodes: readonly Hex[], height: number): Hex {
  if (leaves.length === 0) return emptyNodes[height];
  if (height === 0) return leaves[0];

  const halfCapacity = 2 ** (height - 1);
  return hashChildren(
    rootForLeaves(leaves.slice(0, halfCapacity), emptyNodes, height - 1),
    rootForLeaves(leaves.slice(halfCapacity), emptyNodes, height - 1),
  );
}

describe("MerkleTreeWithHistory", () => {
  test("accepts heights 1 and 31 and initializes empty subtrees and the first root", async () => {
    const { hasher } = await networkHelpers.loadFixture(deployTree);
    for (const height of [1, 31]) {
      const tree = await viem.deployContract("MerkleTreeWithHistoryMock", [height, hasher.address]);
      const expectedRoot = await tree.read.zeros([BigInt(height - 1)]);
      assert.equal(await tree.read.levels(), height);
      assert.equal((await tree.read.hasher()).toLowerCase(), hasher.address);
      assert.equal(await tree.read.nextIndex(), 0);
      assert.equal(await tree.read.currentRootIndex(), 0);
      assert.equal(await tree.read.getLastRoot(), expectedRoot);
      assert.equal(await tree.read.roots([0n]), expectedRoot);
      assert.equal(await tree.read.isKnownRoot([expectedRoot]), true);
      for (let level = 0; level < height; level++) {
        const index = BigInt(level);
        assert.equal(await tree.read.filledSubtrees([index]), await tree.read.zeros([index]));
      }
    }
  });

  test("rejects heights outside the constructor bounds", async () => {
    const { hasher } = await networkHelpers.loadFixture(deployTree);
    await assert.rejects(
      viem.deployContract("MerkleTreeWithHistoryMock", [0, hasher.address]),
      /_levels should be greater than zero/,
    );
    for (const height of [32, 2 ** 32 - 1]) {
      await assert.rejects(
        viem.deployContract("MerkleTreeWithHistoryMock", [height, hasher.address]),
        /_levels should be less than 32/,
      );
    }
  });

  test("derives all empty MiMC nodes from the Confluxia seed and rejects out-of-range indices", async () => {
    const { tree } = await networkHelpers.loadFixture(deployTree);
    const nodes = await Promise.all(Array.from({ length: 32 }, (_, i) => tree.read.zeros([BigInt(i)])));
    const seed = BigInt(keccak256(stringToHex("confluxia"))) % fieldSize;
    const constants = mimcRoundConstants();
    assert.equal(await tree.read.ZERO_VALUE(), seed);
    let expected = seed;
    for (const [level, node] of nodes.entries()) {
      assert.equal(node, word(expected), `empty node at level ${level}`);
      const [left, right] = mimcSponge(expected, 0n, constants);
      [expected] = mimcSponge((left + expected) % fieldSize, right, constants);
    }
    assert.equal(new Set(nodes).size, 32);
    assert.ok(nodes.every((node) => BigInt(node) > 0n && BigInt(node) < fieldSize));
    for (const index of [32n, maxUint256]) {
      await viem.assertions.revertWith(tree.read.zeros([index]), "Index out of bounds");
    }
  });

  test("accepts field endpoints below the modulus and checks each hash input", async () => {
    const { hasher, tree } = await networkHelpers.loadFixture(deployTree);
    assert.equal(await tree.read.FIELD_SIZE(), fieldSize);
    for (const [left, right] of [[zeroHash, word(fieldSize - 1n)], [word(fieldSize - 1n), zeroHash]] as const) {
      assert.equal(await tree.read.hashLeftRight([hasher.address, left, right]), hashChildren(left, right));
    }
    for (const invalid of [fieldSize, maxUint256]) {
      await viem.assertions.revertWith(
        tree.read.hashLeftRight([hasher.address, word(invalid), zeroHash]), "_left should be inside the field",
      );
      await viem.assertions.revertWith(
        tree.read.hashLeftRight([hasher.address, zeroHash, word(invalid)]), "_right should be inside the field",
      );
    }
  });

  test("matches an independently rebuilt root at every insertion, including zero and the maximum field element", async () => {
    const { hasher } = await networkHelpers.loadFixture(deployTree);
    const height = 3;
    const tree = await viem.deployContract("MerkleTreeWithHistoryMock", [height, hasher.address]);
    const emptyNodes = await Promise.all(Array.from({ length: height }, (_, i) => tree.read.zeros([BigInt(i)])));
    const leaves = [zeroHash, word(fieldSize - 1n), word(1n), word(2n), word(3n), word(4n), word(5n), word(6n)];
    for (const [index, leaf] of leaves.entries()) {
      await tree.write.insert([leaf]);
      const root = rootForLeaves(leaves.slice(0, index + 1), emptyNodes, height);
      assert.equal(await tree.read.getLastRoot(), root);
      assert.equal(await tree.read.roots([BigInt(index + 1)]), root);
      assert.equal(await tree.read.nextIndex(), index + 1);
    }
  });

  test("rejects invalid leaves without advancing the tree and rejects inserts after capacity", async () => {
    const { hasher } = await networkHelpers.loadFixture(deployTree);
    const tree = await viem.deployContract("MerkleTreeWithHistoryMock", [1, hasher.address]);
    const initialRoot = await tree.read.getLastRoot();
    await viem.assertions.revertWith(tree.write.insert([word(fieldSize)]), "_left should be inside the field");
    assert.equal(await tree.read.nextIndex(), 0);
    assert.equal(await tree.read.getLastRoot(), initialRoot);

    await tree.write.insert([word(1n)]);
    const firstRoot = await tree.read.getLastRoot();
    await viem.assertions.revertWith(tree.write.insert([word(fieldSize)]), "_right should be inside the field");
    assert.equal(await tree.read.nextIndex(), 1);
    assert.equal(await tree.read.getLastRoot(), firstRoot);

    await tree.write.insert([word(2n)]);
    const fullRoot = await tree.read.getLastRoot();
    await viem.assertions.revertWith(tree.write.insert([word(3n)]), "Merkle tree is full. No more leaves can be added");
    assert.equal(await tree.read.nextIndex(), 2);
    assert.equal(await tree.read.getLastRoot(), fullRoot);
  });

  test("does not advance the tree if its hasher has no code", async () => {
    const tree = await viem.deployContract("MerkleTreeWithHistoryMock", [1, zeroAddress]);
    const initialRoot = await tree.read.getLastRoot();
    await viem.assertions.revert(tree.write.insert([word(1n)]));
    assert.equal(await tree.read.nextIndex(), 0);
    assert.equal(await tree.read.getLastRoot(), initialRoot);
  });

  test("retains exactly 100 roots and overwrites the oldest slots after wraparound", async () => {
    const { hasher } = await networkHelpers.loadFixture(deployTree);
    const tree = await viem.deployContract("MerkleTreeWithHistoryMock", [7, hasher.address]);
    const historySize = await tree.read.ROOT_HISTORY_SIZE();
    assert.equal(historySize, 100);
    assert.equal(await tree.read.isKnownRoot([zeroHash]), false);
    assert.equal(await tree.read.isKnownRoot([word(maxUint256)]), false);
    const roots = [await tree.read.getLastRoot()];

    for (let i = 1; i < historySize; i++) {
      await tree.write.insert([word(BigInt(i))]);
      roots.push(await tree.read.getLastRoot());
    }
    assert.equal(new Set(roots).size, historySize);
    for (const root of roots) assert.equal(await tree.read.isKnownRoot([root]), true);

    await tree.write.insert([word(BigInt(historySize))]);
    assert.equal(await tree.read.currentRootIndex(), 0);
    assert.equal(await tree.read.isKnownRoot([roots[0]]), false);
    assert.equal(await tree.read.isKnownRoot([roots[1]]), true);
    assert.equal(await tree.read.roots([0n]), await tree.read.getLastRoot());

    await tree.write.insert([word(BigInt(historySize + 1))]);
    assert.equal(await tree.read.currentRootIndex(), 1);
    assert.equal(await tree.read.isKnownRoot([roots[1]]), false);
    assert.equal(await tree.read.isKnownRoot([roots[2]]), true);
    assert.equal(await tree.read.isKnownRoot([await tree.read.getLastRoot()]), true);
  });
});

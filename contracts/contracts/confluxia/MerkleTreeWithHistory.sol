// Confluxia

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IHasher {
  function MiMCSponge(uint256 in_xL, uint256 in_xR) external pure returns (uint256 xL, uint256 xR);
}

contract MerkleTreeWithHistory {
  uint256 public constant FIELD_SIZE = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
  uint256 public constant ZERO_VALUE = uint256(keccak256("confluxia")) % FIELD_SIZE;
  IHasher public immutable hasher;

  uint32 public levels;

  // the following variables are made public for easier testing and debugging and
  // are not supposed to be accessed in regular code

  // filledSubtrees and roots could be bytes32[size], but using mappings makes it cheaper because
  // it removes index range check on every interaction
  mapping(uint256 => bytes32) public filledSubtrees;
  mapping(uint256 => bytes32) public roots;
  uint32 public constant ROOT_HISTORY_SIZE = 100;
  uint32 public currentRootIndex = 0;
  uint32 public nextIndex = 0;

  constructor(uint32 _levels, IHasher _hasher) {
    require(_levels > 0, "_levels should be greater than zero");
    require(_levels < 32, "_levels should be less than 32");
    levels = _levels;
    hasher = _hasher;

    for (uint32 i = 0; i < _levels; i++) {
      filledSubtrees[i] = zeros(i);
    }

    roots[0] = zeros(_levels - 1);
  }

  /**
    @dev Hash 2 tree leaves, returns MiMC(_left, _right)
  */
  function hashLeftRight(
    IHasher _hasher,
    bytes32 _left,
    bytes32 _right
  ) public pure returns (bytes32) {
    require(uint256(_left) < FIELD_SIZE, "_left should be inside the field");
    require(uint256(_right) < FIELD_SIZE, "_right should be inside the field");
    uint256 R = uint256(_left);
    uint256 C = 0;
    (R, C) = _hasher.MiMCSponge(R, C);
    R = addmod(R, uint256(_right), FIELD_SIZE);
    (R, C) = _hasher.MiMCSponge(R, C);
    return bytes32(R);
  }

  function _insert(bytes32 _leaf) internal returns (uint32 index) {
    uint32 _nextIndex = nextIndex;
    require(_nextIndex != uint32(2)**levels, "Merkle tree is full. No more leaves can be added");
    uint32 currentIndex = _nextIndex;
    bytes32 currentLevelHash = _leaf;
    bytes32 left;
    bytes32 right;

    for (uint32 i = 0; i < levels; i++) {
      if (currentIndex % 2 == 0) {
        left = currentLevelHash;
        right = zeros(i);
        filledSubtrees[i] = currentLevelHash;
      } else {
        left = filledSubtrees[i];
        right = currentLevelHash;
      }
      currentLevelHash = hashLeftRight(hasher, left, right);
      currentIndex /= 2;
    }

    uint32 newRootIndex = (currentRootIndex + 1) % ROOT_HISTORY_SIZE;
    currentRootIndex = newRootIndex;
    roots[newRootIndex] = currentLevelHash;
    nextIndex = _nextIndex + 1;
    return _nextIndex;
  }

  /**
    @dev Whether the root is present in the root history
  */
  function isKnownRoot(bytes32 _root) public view returns (bool) {
    if (_root == 0) {
      return false;
    }
    uint32 _currentRootIndex = currentRootIndex;
    uint32 i = _currentRootIndex;
    do {
      if (_root == roots[i]) {
        return true;
      }
      if (i == 0) {
        i = ROOT_HISTORY_SIZE;
      }
      i--;
    } while (i != _currentRootIndex);
    return false;
  }

  /**
    @dev Returns the last root
  */
  function getLastRoot() public view returns (bytes32) {
    return roots[currentRootIndex];
  }

  /// @dev Each empty node above level zero is the MiMC hash of the previous node with itself.
  function zeros(uint256 i) public pure returns (bytes32) {
    if (i == 0) return bytes32(ZERO_VALUE);
    else if (i == 1) return bytes32(0x1836cf16b6e2f953c007c1297d39c1fe71816f1d909bb7649a220bcf9ab2e8e1);
    else if (i == 2) return bytes32(0x288a160f36e3fa405a0c6ac5dacd61133d979d9093f2017b0ae5a780230243c9);
    else if (i == 3) return bytes32(0x257a9eb4ac833fb42ebafc4f08a6f5bb6910a8cb41166e04e593af0861f1bf07);
    else if (i == 4) return bytes32(0x2319c0be2ca89ed198233a2db8300161bdc65d97fc10f342dfd2fcead6c2c5e3);
    else if (i == 5) return bytes32(0x02b6f24e32ad8758f81298a289c35079d2da06f17064131417d4c5bfeb2111a9);
    else if (i == 6) return bytes32(0x15a03d673eb0b1344a3d881134a2b760a09ddcf6226a6d87394306ddef373eb4);
    else if (i == 7) return bytes32(0x19f4b02e13f113f93dbb74705b73c65bd8d3c184622c1cd1a1758dd25721973f);
    else if (i == 8) return bytes32(0x1bca38fcb3fcb62a0e400d10ab32d12657165c31e9cf76b1417b6dcea20416b0);
    else if (i == 9) return bytes32(0x293cb7fa7a024df4486bcf013cf06f5b80079615c078de65e6aa70ccabedf6d7);
    else if (i == 10) return bytes32(0x11f4dc57516746261f84d0c199eed2b104fac8a023ad183b5f23c124d6bff8ba);
    else if (i == 11) return bytes32(0x1e6cfa03e33b6a9766903f2eb4d3f6daa19948b780a4ec3e2ce3b7fd9db6b859);
    else if (i == 12) return bytes32(0x22cb581d72dd6b6c672253f984c32f31cfcfcb20f80687f83c28fcda7bfffbae);
    else if (i == 13) return bytes32(0x187720180b5201e39bed8bfbe66dd9f3e8f2c69ea5c6901ae4c675f4e946b36f);
    else if (i == 14) return bytes32(0x0886363014c1e604fef306549cd5248f40f9fac92ba622cbe43853b9af76dc7a);
    else if (i == 15) return bytes32(0x15506b1c26367f67b3cfd8d84261e0325cef43cc99cfc25f317745024523285e);
    else if (i == 16) return bytes32(0x2e04fcdf5f154a0420953df0aae023b52e4bfed75a37966e4aa240219f1880af);
    else if (i == 17) return bytes32(0x0d96e86711634347602bd23fdecfb6a8c62faf89159454a4c9c051a5ebd7a6f8);
    else if (i == 18) return bytes32(0x0c7d140d1d353d6fe30f36752471835e3788dd7ce67de3a394fae3c0a3a215c5);
    else if (i == 19) return bytes32(0x283bcde34eb757a709464ac3bf0aa06cdec1ffe651f784778c23b22219c0f924);
    else if (i == 20) return bytes32(0x1024e73b3b6b2dfbfdc78f223de97ef244d11bf6ac8b3f0e19b916e826a6396b);
    else if (i == 21) return bytes32(0x10e5fb153c85207fc05072ca7b60eb038e14b6be455b035700af880363df0a90);
    else if (i == 22) return bytes32(0x0898fcf7f69641e94eddff1fbfb45922bda5423c62c4bee60ed789a8ea7b5884);
    else if (i == 23) return bytes32(0x29a95f0e76957efea48f210beddd2eeeb56caae97c5a61e9bee1ba777a4bbc99);
    else if (i == 24) return bytes32(0x03397af0f7a437f100bcbe894fb95e53a7fa9abda3b5d4c284d5ad9ed8b828a4);
    else if (i == 25) return bytes32(0x2f851abf020d8472f175d675db973843dfb782cc47d7e33f141b3ffb73eac49e);
    else if (i == 26) return bytes32(0x0708fe9e24d05097d9d8472ee507710758cf7aa0e945be67f3511afade2df8fb);
    else if (i == 27) return bytes32(0x0441bd7ba674ed2122a5e89ac2416c0479187553c66308def046f524b82136df);
    else if (i == 28) return bytes32(0x2d804521c3ae2d9f34940e5f35f446179a31ae82e3b14cdc30d3e3eccb708661);
    else if (i == 29) return bytes32(0x248731c47fcb832e54404498dc6d75313d394a304936f3728d74d2ee85defbba);
    else if (i == 30) return bytes32(0x07f1af650fb02196ae0d5f8a6edd34c3890735177810b7fd8bf986446d0cbd19);
    else if (i == 31) return bytes32(0x2a0aa06067ced857902e1a6508e0b8d59d12f6225068dff75dfee13f54dfd958);
    else revert("Index out of bounds");
  }
}

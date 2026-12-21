"""One artificial deposit, with an independent Python implementation of MiMCSponge."""
from eth_utils import keccak

FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617
ZERO = int.from_bytes(keccak(text="confluxia"), "big") % FIELD


def root_for(leaf):
    constants = [0]
    h = keccak(text="mimcsponge")
    for _ in range(218):
        h = keccak(h)
        constants.append(int.from_bytes(h, "big") % FIELD)
    constants.append(0)

    def combine(a, b):
        left = right = 0
        for item in (a, b):
            left = (left + item) % FIELD
            for k in constants:
                left, right = (right + pow(left + k, 5, FIELD)) % FIELD, left
            left, right = right, left
        return left

    zero = ZERO
    for _ in range(20):
        leaf, zero = combine(leaf, zero), combine(zero, zero)
    return leaf

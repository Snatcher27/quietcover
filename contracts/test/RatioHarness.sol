// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEbool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {EncryptedRatio} from "../EncryptedRatio.sol";

/// @notice Tests only: exposes EncryptedRatio and checks what the test helpers produce.
contract RatioHarness is ZamaMultiChainConfig {
    euint64 public result;
    ebool public side;
    euint64 public amount;

    function compute(
        externalEuint64 n,
        bytes calldata nProof,
        externalEuint64 d,
        bytes calldata dProof
    ) external {
        result = EncryptedRatio.ratio(FHE.fromExternal(n, nProof), FHE.fromExternal(d, dProof));
        FHE.allowThis(result);
        FHE.allow(result, msg.sender);
    }

    /// @dev Takes the two inputs of a join under one proof.
    function echoJoin(externalEbool side_, externalEuint64 amount_, bytes calldata proof) external {
        side = FHE.fromExternal(side_, proof);
        amount = FHE.fromExternal(amount_, proof);
        FHE.allowThis(side);
        FHE.makePubliclyDecryptable(side);
        FHE.allowThis(amount);
        FHE.allow(amount, msg.sender);
    }

    /// @dev Reverts unless `proof` is the KMS signature over `cleartexts` for `handles`.
    function verify(bytes32[] calldata handles, bytes calldata cleartexts, bytes calldata proof) external {
        FHE.checkSignatures(handles, cleartexts, proof);
    }
}

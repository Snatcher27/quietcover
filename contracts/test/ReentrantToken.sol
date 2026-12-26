// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {euint64, externalEbool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {QuietCover} from "../QuietCover.sol";
import {TestConfidentialToken} from "./TestConfidentialToken.sol";

/// @notice Tests only: a hostile token that calls back into `join` while it is being paid.
contract ReentrantToken is TestConfidentialToken {
    function confidentialTransferFrom(address, address, euint64 amount) public override returns (euint64) {
        QuietCover(msg.sender).join(0, externalEbool.wrap(0), externalEuint64.wrap(0), "");
        return amount;
    }
}

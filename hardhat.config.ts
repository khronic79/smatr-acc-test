import { defineConfig } from "hardhat/config";
import ethers from "@nomicfoundation/hardhat-ethers";

export default defineConfig({
  plugins: [ethers],
  solidity: "0.8.39",
  networks: {
    demo: {
      type: "edr-simulated",
      // Получаем квитанцию со статусом 0 даже при откате транзакции.
      throwOnTransactionFailures: false,
    },
  },
});

<?php

declare(strict_types=1);

use Phinx\Migration\AbstractMigration;

final class CreatePhinxSmokeProbe extends AbstractMigration
{
    public function change(): void
    {
        $table = $this->table('_bird_phinx_smoke_probe', [
            'id' => true,
            'signed' => false,
            'engine' => 'InnoDB',
            'encoding' => 'utf8mb4',
            'collation' => 'utf8mb4_unicode_ci',
        ]);

        $table
            ->addColumn('code', 'string', ['limit' => 64, 'null' => false])
            ->addColumn('created_at', 'datetime', ['null' => false])
            ->addIndex(['code'], ['unique' => true, 'name' => 'uk_phinx_smoke_code'])
            ->create();
    }
}

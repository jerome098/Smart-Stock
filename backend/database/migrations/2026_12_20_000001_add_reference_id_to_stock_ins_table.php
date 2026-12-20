<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('stock_ins') && ! Schema::hasColumn('stock_ins', 'reference_id')) {
            Schema::table('stock_ins', function (Blueprint $table) {
                $table->string('reference_id', 40)->nullable()->unique()->after('po_number');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('stock_ins') && Schema::hasColumn('stock_ins', 'reference_id')) {
            Schema::table('stock_ins', function (Blueprint $table) {
                $table->dropUnique(['reference_id']);
                $table->dropColumn('reference_id');
            });
        }
    }
};
